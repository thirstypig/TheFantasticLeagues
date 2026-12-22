import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SquaresGrid } from "../components/SquaresGrid";

const names = new Map([[1, "Alex Chen"], [2, "Rosa Diaz"]]);
const base = {
  gridSize: 10 as const,
  claims: [{ row: 0, col: 0, userId: 1 }, { row: 0, col: 1, userId: 2 }],
  names,
  meId: 1,
  awayLabel: "NYG",
  homeLabel: "DET",
  colDigits: [] as number[],
  rowDigits: [] as number[],
  canPick: true,
  atMax: false,
};

const cell = (r: number, c: number) => screen.getAllByRole("gridcell")[r * 10 + c];

describe("SquaresGrid", () => {
  it("draws every square with owner initials and a spoken label", () => {
    render(<SquaresGrid {...base} />);
    expect(screen.getAllByRole("gridcell")).toHaveLength(100);
    expect(cell(0, 0)).toHaveTextContent("AC");
    expect(cell(0, 0)).toHaveAccessibleName("DET ?, NYG ?: yours");
    expect(cell(0, 1)).toHaveAccessibleName("DET ?, NYG ?: taken by Rosa Diaz");
    expect(cell(5, 5)).toHaveAccessibleName("DET ?, NYG ?: open");
  });

  it("taps an open square to claim and yours to give back; ignores someone else's", () => {
    const onTap = vi.fn();
    render(<SquaresGrid {...base} onTap={onTap} />);
    fireEvent.click(cell(5, 5));
    fireEvent.click(cell(0, 0));
    fireEvent.click(cell(0, 1));
    expect(onTap.mock.calls).toEqual([[5, 5, false], [0, 0, true]]);
  });

  it("at the limit, open squares do nothing but yours can still be given back", () => {
    const onTap = vi.fn();
    render(<SquaresGrid {...base} atMax onTap={onTap} />);
    expect(cell(5, 5)).toHaveAttribute("aria-disabled", "true");
    expect(cell(5, 5)).toHaveAccessibleName(/you're at your limit/);
    fireEvent.click(cell(5, 5));
    fireEvent.click(cell(0, 0));
    expect(onTap.mock.calls).toEqual([[0, 0, true]]);
  });

  it("does nothing once picking is closed, and ignores the square being saved", () => {
    const onTap = vi.fn();
    const { rerender } = render(<SquaresGrid {...base} canPick={false} onTap={onTap} />);
    fireEvent.click(cell(5, 5));
    fireEvent.click(cell(0, 0));
    rerender(<SquaresGrid {...base} busyKey="5,5" onTap={onTap} />);
    fireEvent.click(cell(5, 5));
    expect(onTap).not.toHaveBeenCalled();
  });

  it("labels squares with the drawn numbers once the board locks", () => {
    const colDigits = [3, 1, 4, 0, 5, 9, 2, 6, 8, 7];
    const rowDigits = [7, 8, 6, 2, 9, 5, 0, 4, 1, 3];
    render(<SquaresGrid {...base} canPick={false} colDigits={colDigits} rowDigits={rowDigits} />);
    expect(cell(0, 0)).toHaveAccessibleName("DET 7, NYG 3: yours");
    expect(cell(9, 9)).toHaveAccessibleName("DET 3, NYG 7: unsold");
  });

  it("gives each 5×5 row and column two numbers", () => {
    const d = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    render(<SquaresGrid {...base} gridSize={5} claims={[]} canPick={false} colDigits={d} rowDigits={[...d].reverse()} />);
    const cells = screen.getAllByRole("gridcell");
    expect(cells).toHaveLength(25);
    expect(cells[0]).toHaveAccessibleName("DET 9,8, NYG 0,1: unsold");
    expect(cells[24]).toHaveAccessibleName("DET 1,0, NYG 8,9: unsold");
  });

  it("marks winning squares: an owned one keeps its initials, an unsold one shows the period", () => {
    const marks = new Map([["0,0", "Q1 · F"], ["4,4", "H"]]);
    render(<SquaresGrid {...base} canPick={false} marks={marks} />);
    expect(cell(0, 0)).toHaveTextContent("AC");
    expect(cell(0, 0)).toHaveClass("sq-cell--win");
    expect(cell(0, 0)).toHaveAccessibleName("DET ?, NYG ?: yours: won Q1 · F");
    expect(cell(4, 4)).toHaveTextContent("H");
    expect(cell(4, 4)).toHaveClass("sq-cell--win-unsold");
    expect(cell(4, 4)).toHaveAccessibleName("DET ?, NYG ?: unsold: won H");
    expect(cell(5, 5)).not.toHaveClass("sq-cell--win");
  });
});
