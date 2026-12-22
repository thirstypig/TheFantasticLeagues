import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../../auth/AuthProvider";
import { createBoard, getGames, squaresErrorOf, type ChosenGame, type FeedGame, type SquaresSport } from "../api";
import { Matchup, SquaresGate, TeamLogo } from "../components/parts";
import { PERIOD_LABELS, kickoff, money, parsePrice, prizePreview, sportLabel, ymd } from "../lib/format";

const GAME_KEY = "squares:new-game";

function loadGame(): ChosenGame | null {
  try {
    const raw = sessionStorage.getItem(GAME_KEY);
    return raw ? (JSON.parse(raw) as ChosenGame) : null;
  } catch {
    return null;
  }
}

function saveGame(g: ChosenGame | null) {
  if (g) sessionStorage.setItem(GAME_KEY, JSON.stringify(g));
  else sessionStorage.removeItem(GAME_KEY);
}

// ─── Step 1: pick a game ─────────────────────────────────────────────────────

function nextDays(n: number): Date[] {
  const start = new Date();
  start.setHours(12, 0, 0, 0);
  return Array.from({ length: n }, (_, i) => new Date(start.getTime() + i * 86_400_000));
}

export function PickGameStep({ onNext }: { onNext: (g: ChosenGame) => void }) {
  const saved = loadGame();
  const [sport, setSport] = useState<SquaresSport>(saved?.sport ?? "NFL");
  const days = useMemo(() => nextDays(14), []);
  const [date, setDate] = useState(ymd(days[0]));
  const [games, setGames] = useState<FeedGame[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [chosen, setChosen] = useState<ChosenGame | null>(saved);
  const [manual, setManual] = useState(saved != null && saved.espnEventId == null);
  const [form, setForm] = useState({ awayTeam: "", homeTeam: "", kickoffAt: "" });

  useEffect(() => {
    if (manual) return;
    let live = true;
    setGames(null);
    getGames(sport, date)
      .then((r) => { if (live) { setGames(r.games); setUnavailable(r.unavailable); } })
      .catch(() => { if (live) { setGames([]); setUnavailable(true); } });
    return () => { live = false; };
  }, [sport, date, manual]);

  const manualGame: ChosenGame | null =
    form.awayTeam.trim() && form.homeTeam.trim() && form.kickoffAt && !Number.isNaN(Date.parse(form.kickoffAt))
      ? {
          sport, espnEventId: null, awayTeam: form.awayTeam.trim(), homeTeam: form.homeTeam.trim(),
          awayAbbr: null, homeAbbr: null, awayLogoUrl: null, homeLogoUrl: null,
          kickoffAt: new Date(form.kickoffAt).toISOString(),
        }
      : null;
  const pick = manual ? manualGame : chosen;

  return (
    <div className="sq-page">
      <p className="sq-kicker">New squares board · Step 1 of 2</p>
      <h1 className="sq-title">Pick a game</h1>
      <div className="sq-seg" role="group" aria-label="Sport">
        {(["NFL", "NCAAF"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={sport === s} onClick={() => { setSport(s); setChosen(null); }}>
            {sportLabel(s)}
          </button>
        ))}
      </div>

      {manual ? (
        <div className="sq-card">
          <h2>Enter a game yourself</h2>
          <label className="sq-field">Away team
            <input value={form.awayTeam} maxLength={60} onChange={(e) => setForm({ ...form, awayTeam: e.target.value })} />
          </label>
          <label className="sq-field">Home team
            <input value={form.homeTeam} maxLength={60} onChange={(e) => setForm({ ...form, homeTeam: e.target.value })} />
          </label>
          <label className="sq-field">Kickoff
            <input type="datetime-local" value={form.kickoffAt} onChange={(e) => setForm({ ...form, kickoffAt: e.target.value })} />
            <small>Your local time.</small>
          </label>
          <p className="sq-muted" style={{ marginTop: 12 }}>
            <button type="button" className="sq-btn sq-btn--link" onClick={() => setManual(false)}>Back to the game list</button>
          </p>
        </div>
      ) : (
        <>
          <div className="sq-days" role="group" aria-label="Game day">
            {days.map((d) => {
              const v = ymd(d);
              return (
                <button key={v} type="button" aria-pressed={date === v} onClick={() => setDate(v)}>
                  {d.toLocaleDateString("en-US", { weekday: "short" })}
                  <b>{d.getDate()}</b>
                </button>
              );
            })}
          </div>
          {games == null ? (
            <p className="sq-muted" style={{ marginTop: 14 }}>Loading games…</p>
          ) : unavailable ? (
            <p className="sq-banner" role="status">The game list isn’t loading right now. You can enter the game yourself.</p>
          ) : games.length === 0 ? (
            <p className="sq-muted" style={{ marginTop: 14 }}>No {sportLabel(sport)} games that day.</p>
          ) : (
            <div role="list" aria-label="Games">
              {games.map((g) => {
                const selected = chosen?.espnEventId === g.espnEventId;
                return (
                  <button
                    key={g.espnEventId}
                    type="button"
                    role="listitem"
                    className="sq-game"
                    aria-pressed={selected}
                    onClick={() => setChosen({ ...g, sport })}
                  >
                    <TeamLogo url={g.awayLogoUrl} abbr={g.awayAbbr} name={g.awayTeam} />
                    <TeamLogo url={g.homeLogoUrl} abbr={g.homeAbbr} name={g.homeTeam} />
                    <span className="sq-game__teams">
                      <strong>{g.awayTeam} at {g.homeTeam}</strong>
                      <span className="sq-muted">{kickoff(g.kickoffAt)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <p className="sq-muted" style={{ marginTop: 14 }}>
            Games and kickoff times come from ESPN. Can’t find yours?{" "}
            <button type="button" className="sq-btn sq-btn--link" onClick={() => setManual(true)}>Enter a game yourself</button>.
          </p>
        </>
      )}

      <button
        type="button"
        className="sq-btn sq-btn--primary sq-btn--block"
        style={{ marginTop: 16 }}
        disabled={!pick}
        onClick={() => pick && onNext(pick)}
      >
        Next: board settings
      </button>
    </div>
  );
}

// ─── Step 2: board settings ──────────────────────────────────────────────────

export function SettingsStep({ game, onBack }: { game: ChosenGame; onBack: () => void }) {
  const nav = useNavigate();
  const { user } = useAuth();
  const [gridSize, setGridSize] = useState<5 | 10>(10);
  const [price, setPrice] = useState("10");
  const [max, setMax] = useState("");
  const [split, setSplit] = useState(["25", "25", "25", "25"]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const squares = gridSize * gridSize;
  const priceCents = parsePrice(price);
  const pct = split.map((s) => (/^\d{1,3}$/.test(s.trim()) ? Number(s) : NaN));
  const total = pct.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  const splitOk = pct.every(Number.isFinite) && total === 100;
  const maxN = max.trim() === "" ? null : Number(max);
  const maxOk = maxN === null || (Number.isInteger(maxN) && maxN >= 1 && maxN <= squares);
  const shares = prizePreview(squares, priceCents ?? 0, pct);
  const ready = priceCents != null && splitOk && maxOk && !saving;

  async function create() {
    if (!ready || priceCents == null) return;
    setSaving(true);
    setError(null);
    try {
      const { id } = await createBoard({
        ...game,
        title: `${game.awayTeam} at ${game.homeTeam}`,
        gridSize,
        priceCents,
        payoutSplit: pct,
        maxSquaresPerUser: maxN,
        displayName: user?.name?.trim().slice(0, 40) || undefined,
      });
      saveGame(null);
      nav(`/squares/${id}/share`, { replace: true });
    } catch (err) {
      setError(squaresErrorOf(err).message);
      setSaving(false);
    }
  }

  return (
    <div className="sq-page">
      <p className="sq-kicker">New squares board · Step 2 of 2</p>
      <h1 className="sq-title">Board settings</h1>

      <div className="sq-card">
        <Matchup {...game} />
        <p className="sq-sub" style={{ marginTop: 6 }}>{sportLabel(game.sport)} · {kickoff(game.kickoffAt)}</p>
        <button type="button" className="sq-btn sq-btn--link" style={{ marginTop: 8 }} onClick={onBack}>Change game</button>
      </div>

      <div className="sq-card">
        <h2>Board size</h2>
        <div className="sq-seg" role="group" aria-label="Board size">
          <button type="button" aria-pressed={gridSize === 10} onClick={() => setGridSize(10)}>10 × 10 · 100 squares</button>
          <button type="button" aria-pressed={gridSize === 5} onClick={() => setGridSize(5)}>5 × 5 · 25 squares</button>
        </div>
        <p className="sq-muted" style={{ marginTop: 8 }}>
          {gridSize === 10
            ? "One number each way per square."
            : "5 × 5 suits a smaller group. Each row and column gets two numbers, so each square covers 4 of the 100 score combinations."}
        </p>
      </div>

      <div className="sq-card">
        <h2>Squares</h2>
        <label className="sq-field">Price per square
          <span className="sq-prefix">$<input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={priceCents == null} /></span>
          {priceCents == null ? <small style={{ color: "var(--am-negative)" }}>Enter a price from $0 to $1,000.</small> : null}
        </label>
        <label className="sq-field">Max per person
          <input inputMode="numeric" value={max} placeholder="No limit" onChange={(e) => setMax(e.target.value)} aria-invalid={!maxOk} />
          <small>{maxOk ? "Leave it blank and anyone can pick as many squares as they like." : `Enter a number from 1 to ${squares}, or leave it blank.`}</small>
        </label>
      </div>

      <div className="sq-card">
        <h2>Prize split</h2>
        <p className="sq-muted">
          Prizes if the board fills: {squares} squares × {money(priceCents ?? 0)} = <strong>{money(squares * (priceCents ?? 0))}</strong>
        </p>
        <table className="sq-split">
          <tbody>
            {PERIOD_LABELS.map((label, i) => (
              <tr key={label}>
                <td>{label}{label === "Final" ? <div className="sq-muted">Includes overtime</div> : null}</td>
                <td>
                  <input
                    aria-label={`${label} percent`}
                    inputMode="numeric"
                    value={split[i]}
                    onChange={(e) => setSplit(split.map((s, j) => (j === i ? e.target.value : s)))}
                  /> %
                </td>
                <td>{money(shares[i])}</td>
              </tr>
            ))}
            <tr className="sq-split__total">
              <td>Total</td>
              <td style={{ color: splitOk ? undefined : "var(--am-negative)" }}>{total}%</td>
              <td>{money(squares * (priceCents ?? 0))}</td>
            </tr>
          </tbody>
        </table>
        <p className="sq-muted" style={{ marginTop: 8, color: splitOk ? undefined : "var(--am-negative)" }}>
          The four must add up to 100%. If the board isn’t full when you lock it, you’ll choose how prizes work then.
        </p>
      </div>

      {error ? <p className="sq-error" role="alert">{error}</p> : null}
      <button type="button" className="sq-btn sq-btn--primary sq-btn--block" style={{ marginTop: 16 }} disabled={!ready} onClick={create}>
        {saving ? "Creating…" : "Create board"}
      </button>
      <p className="sq-muted" style={{ marginTop: 8, textAlign: "center" }}>You can change these until someone picks a square.</p>
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

/** Step 1 at /squares/new, step 2 at /squares/new?step=settings (a real history entry, so Back works). */
export default function NewBoard() {
  const [params, setParams] = useSearchParams();
  const game = loadGame();
  const onSettings = params.get("step") === "settings" && game != null;
  return (
    <SquaresGate>
      {onSettings ? (
        <SettingsStep game={game} onBack={() => setParams({})} />
      ) : (
        <>
          <PickGameStep onNext={(g) => { saveGame(g); setParams({ step: "settings" }); }} />
          <p className="sq-page sq-muted" style={{ paddingTop: 0 }}><Link to="/squares">Back to your boards</Link></p>
        </>
      )}
    </SquaresGate>
  );
}
