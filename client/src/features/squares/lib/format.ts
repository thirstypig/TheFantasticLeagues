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
