import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ApiError } from "../../../api/base";

vi.mock("../api", async (orig) => ({
  ...(await orig<typeof import("../api")>()),
  cancelBoard: vi.fn(),
  getBoard: vi.fn(),
  getMoney: vi.fn(),
  listBoards: vi.fn(),
}));
import { cancelBoard, getBoard, getMoney, listBoards, type BoardView, type SquaresStatus } from "../api";
import BoardPage from "../pages/BoardPage";

import CancelBoard from "../components/CancelBoard";

beforeEach(() => vi.clearAllMocks());

describe("CancelBoard", () => {
  it("asks to confirm before cancelling, then reports back", async () => {
    vi.mocked(cancelBoard).mockResolvedValue({});
    const onCancelled = vi.fn();
    render(<CancelBoard boardId={12} onCancelled={onCancelled} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel this board" }));
    expect(cancelBoard).not.toHaveBeenCalled();
    expect(screen.getByText(/can't be undone/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Yes, cancel the board" }));
    await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
    expect(cancelBoard).toHaveBeenCalledWith(12);
  });

  it("backs out with Keep the board", () => {
    render(<CancelBoard boardId={12} onCancelled={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel this board" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep the board" }));
    expect(screen.getByRole("button", { name: "Cancel this board" })).toBeInTheDocument();
    expect(cancelBoard).not.toHaveBeenCalled();
  });

  it("shows the server's message when cancelling fails", async () => {
    vi.mocked(cancelBoard).mockRejectedValue(
      new ApiError({
        message: "x",
        status: 409,
        url: "/api/squares/boards/12/cancel",
        requestId: null,
        body: { code: "NOT_CANCELLABLE", error: "This board is already finished" },
      }),
    );
    const onCancelled = vi.fn();
    render(<CancelBoard boardId={12} onCancelled={onCancelled} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel this board" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, cancel the board" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This board is already finished");
    expect(onCancelled).not.toHaveBeenCalled();
  });
});

// ─── Who sees it on the board page ───────────────────────────────────



function view(status: SquaresStatus, isCommissioner: boolean): BoardView {
  return {
    board: {
      id: 12, title: "Big Game", sport: "NFL", awayTeam: "Away", homeTeam: "Home", awayAbbr: null, homeAbbr: null,
      awayLogoUrl: null, homeLogoUrl: null, kickoffAt: "2027-02-14T23:30:00Z", gridSize: 5, priceCents: 500, status,
      commissionerUserId: 1, payoutSplit: [25, 25, 25, 25], maxSquaresPerUser: null,
      colDigits: status === "OPEN" ? [] : [0, 1, 2, 3, 4], rowDigits: status === "OPEN" ? [] : [0, 1, 2, 3, 4],
      prizeMode: status === "OPEN" ? null : "SHARE_OF_SOLD", lockedAt: status === "OPEN" ? null : "2027-02-14T23:00:00Z",
    },
    members: [{ userId: 1, displayName: "Comm" }],
    claims: [],
    scores: [],
    me: { userId: isCommissioner ? 1 : 2, isCommissioner, squares: 0 },
  };
}

describe("BoardPage cancel control", () => {
  beforeEach(() => {
    vi.mocked(listBoards).mockResolvedValue({ boards: [], hidden: false });
    vi.mocked(getMoney).mockResolvedValue({ prizes: { periods: [] } } as never);
  });

  async function renderBoard(status: SquaresStatus, isCommissioner: boolean) {
    vi.mocked(getBoard).mockResolvedValue(view(status, isCommissioner));
    render(
      <MemoryRouter initialEntries={["/squares/12"]}>
        <Routes><Route path="/squares/:id" element={<BoardPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText("Big Game");
  }

  it.each(["OPEN", "LOCKED"] as const)("is offered to the commissioner of a %s board", async (status) => {
    await renderBoard(status, true);
    expect(screen.getByRole("button", { name: "Cancel this board" })).toBeInTheDocument();
  });

  it.each(["FINAL", "CANCELLED"] as const)("is not offered on a %s board", async (status) => {
    await renderBoard(status, true);
    expect(screen.queryByRole("button", { name: "Cancel this board" })).not.toBeInTheDocument();
  });

  it("is not offered to a player", async () => {
    await renderBoard("OPEN", false);
    expect(screen.queryByRole("button", { name: "Cancel this board" })).not.toBeInTheDocument();
  });
});
