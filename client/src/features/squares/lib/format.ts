/** "$10" for whole dollars, "$10.50" otherwise. */
export function money(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars)
    ? `$${dollars.toLocaleString("en-US")}`
    : `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Up to two letters for a grid square: "Alex Chen" → "AC", "rosa" → "RO". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** "Sun, Jan 24 · 3:00 PM" in the viewer's own time zone. */
export function kickoff(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
}

/** Local calendar date as YYYY-MM-DD. */
export function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const sportLabel = (s: "NFL" | "NCAAF") => (s === "NFL" ? "NFL" : "College");

/**
 * Each period's prize if the board fills, in cents. Shares round down and the
 * leftover cents go to the Final, matching the server's split.
 */
export function prizePreview(squares: number, priceCents: number, split: number[]): number[] {
  const pot = squares * priceCents;
  const shares = split.map((pct) => Math.floor((pot * (Number.isFinite(pct) ? pct : 0)) / 100));
  // Only a valid split (adding to 100) hands the rounding leftover to the Final;
  // while someone is still typing, each share shows its own percent and no more.
  if (split.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) === 100) {
    shares[shares.length - 1] += pot - shares.reduce((a, b) => a + b, 0);
  }
  return shares;
}

export const PERIOD_LABELS = ["Q1", "Halftime", "Q3", "Final"] as const;

/** Short side names for the grid edges: the abbreviation, or the last word of the team name. */
export const shortName = (name: string, abbr: string | null) => abbr ?? name.split(/\s+/).pop() ?? name;

/** What a refusal means to the person who tapped. */
export function tapMessage(code: string | null, takenBy: string | null | undefined, fallback: string): string {
  switch (code) {
    case "SQUARE_TAKEN": return `${takenBy ?? "Someone"} got that square first. Pick another one.`;
    case "AT_MAX": return fallback;
    case "NOT_OPEN": return "The board just locked, so squares can’t change now.";
    default: return fallback;
  }
}

/** Dollars typed by a person → whole cents, or null if it isn't a sensible price. */
export function parsePrice(v: string): number | null {
  const t = v.trim();
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  const cents = Math.round(Number(t) * 100);
  return cents <= 100_000 ? cents : null;
}

// ─── lock, results, money ────────────────────────────────────────────────────

export const PERIODS = ["Q1", "HALF", "Q3", "FINAL"] as const;
type PeriodCode = (typeof PERIODS)[number];
export const periodLabel = (p: PeriodCode) => PERIOD_LABELS[PERIODS.indexOf(p)];
const nextLabel = (p: PeriodCode) => (p === "FINAL" ? null : PERIOD_LABELS[PERIODS.indexOf(p) + 1]);

/**
 * The two prize rules offered when a board locks before it's full, as each
 * period's prize. Share of sold: the buy-ins actually paid. Full board: as if
 * every square sold; the commissioner covers the difference (`gapCents`).
 */
export function lockOptions(gridSize: number, priceCents: number, sold: number, split: number[]) {
  const shareOfSold = prizePreview(sold, priceCents, split);
  const fullBoard = prizePreview(gridSize * gridSize, priceCents, split);
  return { shareOfSold, fullBoard, soldCents: sold * priceCents, gapCents: (gridSize * gridSize - sold) * priceCents };
}

interface ResultLike {
  period: PeriodCode;
  state: "WON" | "UNSOLD" | "PENDING";
  amountCents?: number;
  carriedInCents?: number | null;
  winnerName?: string | null;
}

/** "Halftime had no owner, so its $230 went to Q3." for each unsold period that rolled, plus the Final refund. */
export function rollNotes(periods: ResultLike[], refundCents: number): string[] {
  const notes: string[] = [];
  for (const p of periods) {
    if (p.state !== "UNSOLD") continue;
    const next = nextLabel(p.period);
    if (next) notes.push(`${periodLabel(p.period)} had no owner, so its ${money(p.amountCents ?? 0)} went to ${next}.`);
  }
  if (refundCents > 0) {
    notes.push(`The Final had no owner, so its ${money(refundCents)} goes back to everyone who paid, split by squares bought.`);
  }
  return notes;
}

/** What a payment row is for, in a few words. */
export function paymentLabel(
  row: { kind: "BUY_IN" | "PRIZE"; period: PeriodCode | null; amountCents: number },
  priceCents: number,
  finalUnsold: boolean,
): string {
  if (row.kind === "BUY_IN") {
    const n = priceCents > 0 ? Math.round(row.amountCents / priceCents) : 0;
    return priceCents > 0 ? `${n} ${n === 1 ? "square" : "squares"}` : "Buy-in";
  }
  if (row.period === "FINAL" && finalUnsold) return "Final refund";
  return row.period ? `${periodLabel(row.period)} prize` : "Prize";
}

/** Links that open the payment app with the person's handle (PayPal also pre-fills the amount). Zelle has none. */
export function payLinks(other: { venmo: string | null; paypal: string | null }, amountCents: number) {
  const links: { label: string; href: string }[] = [];
  if (other.venmo) links.push({ label: "Venmo", href: `https://venmo.com/u/${encodeURIComponent(other.venmo)}` });
  if (other.paypal) {
    links.push({ label: "PayPal", href: `https://paypal.me/${encodeURIComponent(other.paypal)}/${(amountCents / 100).toFixed(2)}` });
  }
  return links;
}

/** The grid's tag for each winning square, keyed "row,col": "Q1", "H", "Q3", "F", or several joined ("Q1 · F"). */
export function winningMarks(periods: { period: PeriodCode; state: string; cell?: { row: number; col: number } }[]): Map<string, string> {
  const short = { Q1: "Q1", HALF: "H", Q3: "Q3", FINAL: "F" } as const;
  const marks = new Map<string, string>();
  for (const p of periods) {
    if (!p.cell) continue; // only decided periods carry a cell
    const key = `${p.cell.row},${p.cell.col}`;
    marks.set(key, marks.has(key) ? `${marks.get(key)} · ${short[p.period]}` : short[p.period]);
  }
  return marks;
}
