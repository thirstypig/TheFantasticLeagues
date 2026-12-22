import { initials } from "../lib/format";

export interface GridClaim { row: number; col: number; userId: number }

interface Props {
  gridSize: 5 | 10;
  claims: GridClaim[];
  names: ReadonlyMap<number, string>;
  meId: number;
  awayLabel: string;
  homeLabel: string;
  /** Empty until the board locks; then a shuffle of 0-9 per side. */
  colDigits: number[];
  rowDigits: number[];
  /** Picking is on: open squares can be taken and yours given back. */
  canPick: boolean;
  /** At your per-person limit: open squares can't be taken, yours can still be given back. */
  atMax: boolean;
  busyKey?: string | null;
  onTap?: (row: number, col: number, mine: boolean) => void;
  /** Winning squares once scores are in, keyed "row,col": e.g. "Q1" or "Q1 · Final". */
  marks?: ReadonlyMap<string, string>;
}

/** Header text for row/column `i`: "?" before the draw, one digit on 10×10, two on 5×5. */
function headerFor(gridSize: 5 | 10, digits: number[], i: number): string {
  if (digits.length !== 10) return "?";
  return gridSize === 10 ? String(digits[i]) : `${digits[2 * i]},${digits[2 * i + 1]}`;
}

export function SquaresGrid({
  gridSize, claims, names, meId, awayLabel, homeLabel, colDigits, rowDigits, canPick, atMax, busyKey, onTap, marks,
}: Props) {
  const owner = new Map(claims.map((c) => [`${c.row},${c.col}`, c.userId]));
  const idx = Array.from({ length: gridSize }, (_, i) => i);
  const drawn = colDigits.length === 10;

  return (
    <div
      className={`sq-grid${gridSize === 5 ? " sq-grid--5" : ""}`}
      style={{ ["--sq-n" as string]: gridSize }}
      role="grid"
      aria-label={`${gridSize} by ${gridSize} squares board. Columns are ${awayLabel}, rows are ${homeLabel}.`}
    >
      {/* Every item is placed explicitly: row 1 = away label, row 2 = column numbers,
          column 1 = home label, column 2 = row numbers, rows 3+ / columns 3+ = squares. */}
      <div className="sq-grid__away" style={{ gridRow: 1 }} aria-hidden="true">{awayLabel} →</div>
      {idx.map((c) => (
        <div
          key={`h${c}`}
          className={`sq-head${drawn ? " sq-head--drawn" : ""}`}
          style={{ gridRow: 2, gridColumn: c + 3 }}
          aria-hidden="true"
        >
          {headerFor(gridSize, colDigits, c)}
        </div>
      ))}

      {idx.map((r) => (
        <div key={`r${r}`} role="row" style={{ display: "contents" }}>
          {r === 0 ? (
            <div className="sq-grid__home" style={{ gridRow: `3 / span ${gridSize}`, gridColumn: 1 }} aria-hidden="true">
              {homeLabel}
            </div>
          ) : null}
          <div
            className={`sq-head${drawn ? " sq-head--drawn" : ""}`}
            style={{ gridRow: r + 3, gridColumn: 2 }}
            aria-hidden="true"
          >
            {headerFor(gridSize, rowDigits, r)}
          </div>
          {idx.map((c) => {
            const key = `${r},${c}`;
            const who = owner.get(key);
            const mine = who === meId;
            const taken = who !== undefined && !mine;
            const name = who !== undefined ? names.get(who) ?? "Someone" : null;
            const dead = !who && canPick && atMax;
            const enabled = canPick && !taken && !dead && busyKey !== key;
            const mark = marks?.get(key);
            const cls = [
              "sq-cell",
              mine && "sq-cell--mine",
              taken && "sq-cell--taken",
              dead && "sq-cell--dead",
              !canPick && "sq-cell--closed",
              mark && (who !== undefined ? "sq-cell--win" : "sq-cell--win-unsold"),
            ]
              .filter(Boolean)
              .join(" ");
            const label = [
              `${homeLabel} ${headerFor(gridSize, rowDigits, r)}, ${awayLabel} ${headerFor(gridSize, colDigits, c)}`,
              mine ? "yours" : taken ? `taken by ${name}` : dead ? "open, you're at your limit" : canPick ? "open" : "unsold",
              ...(mark ? [`won ${mark}`] : []),
            ].join(": ");
            return (
              <button
                key={key}
                type="button"
                role="gridcell"
                className={cls}
                style={{ gridRow: r + 3, gridColumn: c + 3 }}
                aria-label={label}
                aria-disabled={!enabled || undefined}
                onClick={() => enabled && onTap?.(r, c, mine)}
              >
                {name ? initials(name) : mark ?? ""}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
