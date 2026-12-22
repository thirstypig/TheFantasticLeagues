import { useEffect, useRef, useState } from "react";
import { lockBoard, saveScore, squaresErrorOf, type Period, type PrizeMode, type Prizes } from "../api";
import { PERIODS, lockOptions, money, periodLabel, rollNotes } from "../lib/format";

// ─── Lock confirm (the one confirm sheet Squares has: locking can't be undone) ─

export function LockSheet({
  boardId, gridSize, priceCents, sold, split, onCancel, onLocked,
}: {
  boardId: number;
  gridSize: number;
  priceCents: number;
  sold: number;
  split: number[];
  onCancel: () => void;
  onLocked: () => void;
}) {
  const [mode, setMode] = useState<PrizeMode>("SHARE_OF_SOLD");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const total = gridSize * gridSize;
  const opts = lockOptions(gridSize, priceCents, sold, split);
  const sameSplit = split.every((p) => p === split[0]);
  const each = (shares: number[]) => (sameSplit ? `${money(shares[0])} a quarter` : shares.map(money).join(" / "));

  useEffect(() => {
    sheet.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  async function lock() {
    setBusy(true);
    setError(null);
    try {
      await lockBoard(boardId, mode);
      onLocked();
    } catch (err) {
      const e = squaresErrorOf(err);
      setError(e.code === "NOT_OPEN" ? "This board is already locked." : e.message);
      setBusy(false);
    }
  }

  return (
    <div className="sq-sheet-backdrop" onClick={() => !busy && onCancel()}>
      <div
        className="sq-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sq-lock-title"
        tabIndex={-1}
        ref={sheet}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="sq-lock-title" className="sq-sheet__title">Lock the board and draw numbers?</h2>
        <p className="sq-sub">
          {sold} of {total} squares are picked.
          {sold < total
            ? ` The other ${total - sold} stay empty. If an empty square wins a quarter, its prize rolls to the next quarter. If it wins the Final, that prize goes back to everyone who paid, split by squares bought.`
            : ""}
        </p>
        {sold < total ? (
          <fieldset className="sq-choice">
            <legend>How should prizes work?</legend>
            <label>
              <input type="radio" name="prizeMode" checked={mode === "SHARE_OF_SOLD"} onChange={() => setMode("SHARE_OF_SOLD")} />
              <span>
                <strong>Share of what’s picked</strong>
                <span className="sq-muted">{each(opts.shareOfSold)}, from the {money(opts.soldCents)} in buy-ins.</span>
              </span>
            </label>
            <label>
              <input type="radio" name="prizeMode" checked={mode === "FULL_BOARD"} onChange={() => setMode("FULL_BOARD")} />
              <span>
                <strong>Full-board prizes</strong>
                <span className="sq-muted">{each(opts.fullBoard)}. You cover the {money(opts.gapCents)} difference.</span>
              </span>
            </label>
          </fieldset>
        ) : null}
        <p className="sq-muted" style={{ marginTop: 12 }}>After this, no one can pick or give back squares.</p>
        {error ? <p className="sq-error" role="alert">{error}</p> : null}
        <div className="sq-row">
          <button type="button" className="sq-btn" disabled={busy} onClick={onCancel}>Keep picking</button>
          <button type="button" className="sq-btn sq-btn--primary" disabled={busy} onClick={lock}>
            {busy ? "Locking…" : "Lock and draw"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Results strip ───────────────────────────────────────────────────────────

export function Results({
  prizes, scores, meId,
}: {
  prizes: Prizes;
  scores: { period: Period; awayScore: number; homeScore: number }[];
  meId: number;
}) {
  const byPeriod = new Map(scores.map((s) => [s.period, s]));
  const notes = rollNotes(prizes.periods, prizes.refundCents);
  return (
    <section aria-label="Results">
      <ol className="sq-results">
        {prizes.periods.map((p) => {
          const s = byPeriod.get(p.period);
          let who: string;
          if (p.state === "WON") who = p.winnerUserId === meId ? "You" : p.winnerName ?? "Someone";
          else if (p.state === "UNSOLD") who = p.period === "FINAL" ? "Refunded" : "No owner";
          else who = "Not yet";
          const amount = p.state === "PENDING" ? p.baseCents + (p.carriedInCents ?? 0) : p.amountCents;
          return (
            <li key={p.period} className={`sq-result sq-result--${p.state.toLowerCase()}`}>
              <span className="sq-result__period">{periodLabel(p.period)}</span>
              <span className="sq-result__score">{s ? `${s.awayScore}–${s.homeScore}` : "–"}</span>
              <span className="sq-result__who">{who}</span>
              <span className="sq-result__amt">{money(amount)}</span>
            </li>
          );
        })}
      </ol>
      {notes.map((n) => <p key={n} className="sq-muted" style={{ marginTop: 8 }}>{n}</p>)}
    </section>
  );
}

// ─── Score entry (commissioner) ──────────────────────────────────────────────

export function ScoreEntry({
  boardId, awayLabel, homeLabel, scores, onSaved,
}: {
  boardId: number;
  awayLabel: string;
  homeLabel: string;
  scores: { period: Period; awayScore: number; homeScore: number }[];
  onSaved: () => void;
}) {
  const saved = new Map(scores.map((s) => [s.period, s]));
  const nextOpen = PERIODS.find((p) => !saved.has(p)) ?? "FINAL";
  const [period, setPeriod] = useState<Period>(nextOpen);
  const current = saved.get(period);
  const [away, setAway] = useState(current ? String(current.awayScore) : "");
  const [home, setHome] = useState(current ? String(current.homeScore) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pick(p: Period) {
    setPeriod(p);
    const s = saved.get(p);
    setAway(s ? String(s.awayScore) : "");
    setHome(s ? String(s.homeScore) : "");
    setError(null);
  }

  const valid = (v: string) => /^\d{1,3}$/.test(v.trim()) && Number(v) <= 250;
  const ok = valid(away) && valid(home);

  async function save() {
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await saveScore(boardId, period, Number(away), Number(home));
      onSaved();
      const next = PERIODS.find((p) => p !== period && !saved.has(p));
      if (next) pick(next);
    } catch (err) {
      setError(squaresErrorOf(err).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sq-card">
      <h2>Enter the score</h2>
      <p className="sq-muted">The score at the end of each quarter, as the game shows it. Overtime counts toward the Final.</p>
      <div className="sq-seg" role="group" aria-label="Period">
        {PERIODS.map((p) => (
          <button key={p} type="button" aria-pressed={period === p} onClick={() => pick(p)}>
            {periodLabel(p)}{saved.has(p) ? " ✓" : ""}
          </button>
        ))}
      </div>
      <div className="sq-row">
        <label className="sq-field">{awayLabel}
          <input inputMode="numeric" value={away} onChange={(e) => setAway(e.target.value)} aria-invalid={away !== "" && !valid(away)} />
        </label>
        <label className="sq-field">{homeLabel}
          <input inputMode="numeric" value={home} onChange={(e) => setHome(e.target.value)} aria-invalid={home !== "" && !valid(home)} />
        </label>
      </div>
      {current ? <p className="sq-muted" style={{ marginTop: 8 }}>Saved as {current.awayScore}–{current.homeScore}. Saving again corrects it; any prize it moved is marked void with a note.</p> : null}
      {error ? <p className="sq-error" role="alert">{error}</p> : null}
      <button type="button" className="sq-btn sq-btn--primary sq-btn--block" style={{ marginTop: 12 }} disabled={!ok || busy} onClick={save}>
        {busy ? "Saving…" : `Save ${periodLabel(period)} score`}
      </button>
    </div>
  );
}
