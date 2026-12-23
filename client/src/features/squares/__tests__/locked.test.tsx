import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("../../../auth/AuthProvider", () => ({ useAuth: vi.fn(() => ({ user: { venmoHandle: null } })) }));
vi.mock("../api", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../api");
  return { ...actual, lockBoard: vi.fn(), saveScore: vi.fn(), listBoards: vi.fn(), getBoard: vi.fn(), getMoney: vi.fn(), paymentAction: vi.fn() };
});

import { getBoard, getMoney, listBoards, lockBoard, paymentAction, saveScore, type MoneyView, type PaymentRow, type Prizes } from "../api";
import { LockSheet, Results, ScoreEntry } from "../components/locked";
import MoneyPage from "../pages/MoneyPage";

beforeEach(() => vi.clearAllMocks());

describe("LockSheet", () => {
  const props = { boardId: 7, gridSize: 10, priceCents: 1000, sold: 37, split: [25, 25, 25, 25] };

  it("offers both prize rules with their amounts and locks with the one picked", async () => {
    const onLocked = vi.fn();
    vi.mocked(lockBoard).mockResolvedValue({});
    render(<LockSheet {...props} onCancel={vi.fn()} onLocked={onLocked} />);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Lock the board and draw numbers?");
    expect(screen.getByText(/\$92\.50 a quarter, from the \$370 in buy-ins/)).toBeInTheDocument();
    expect(screen.getByText(/\$250 a quarter\. You cover the \$630 difference/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Full-board prizes/));
    fireEvent.click(screen.getByRole("button", { name: "Lock and draw" }));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
    expect(lockBoard).toHaveBeenCalledWith(7, "FULL_BOARD");
  });

  it("defaults to share of what's picked; Keep picking and Escape both back out", () => {
    const onCancel = vi.fn();
    render(<LockSheet {...props} onCancel={onCancel} onLocked={vi.fn()} />);
    expect(screen.getByLabelText(/Share of what’s picked/)).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Keep picking" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(lockBoard).not.toHaveBeenCalled();
  });

  it("says so when someone else locked it first", async () => {
    const { ApiError } = await import("../../../api/base");
    vi.mocked(lockBoard).mockRejectedValue(new ApiError({ message: "x", status: 409, url: "/", requestId: null, body: { code: "NOT_OPEN", error: "x" } }));
    render(<LockSheet {...props} onCancel={vi.fn()} onLocked={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Lock and draw" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This board is already locked.");
  });
});

const prizes: Prizes = {
  potCents: 92_000,
  soldSquares: 92,
  refundCents: 0,
  refunds: [],
  periods: [
    { period: "Q1", state: "WON", cell: { row: 0, col: 0 }, winnerUserId: 1, winnerName: "Alex C.", baseCents: 23_000, carriedInCents: 0, amountCents: 23_000 },
    { period: "HALF", state: "UNSOLD", cell: { row: 1, col: 1 }, winnerName: null, baseCents: 23_000, carriedInCents: 0, amountCents: 23_000 },
    { period: "Q3", state: "WON", cell: { row: 2, col: 2 }, winnerUserId: 2, winnerName: "Kevin L.", baseCents: 23_000, carriedInCents: 23_000, amountCents: 46_000 },
    { period: "FINAL", state: "PENDING", winnerName: null, baseCents: 23_000, carriedInCents: 0 },
  ],
};

describe("Results", () => {
  it("shows each period's score, winner and prize, and why a prize rolled", () => {
    render(
      <Results
        prizes={prizes}
        meId={1}
        scores={[
          { period: "Q1", awayScore: 7, homeScore: 0 },
          { period: "HALF", awayScore: 10, homeScore: 13 },
          { period: "Q3", awayScore: 17, homeScore: 13 },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["Q17–0You$230", "Halftime10–13No owner$230", "Q317–13Kevin L.$460", "Final–Not yet$230"]);
    expect(screen.getByText("Halftime had no owner, so its $230 went to Q3.")).toBeInTheDocument();
  });
});

describe("ScoreEntry", () => {
  it("starts on the first period without a score, refuses bad numbers, saves good ones", async () => {
    const onSaved = vi.fn();
    vi.mocked(saveScore).mockResolvedValue({});
    render(<ScoreEntry boardId={7} awayLabel="BUF" homeLabel="KC" scores={[{ period: "Q1", awayScore: 7, homeScore: 0 }]} onSaved={onSaved} />);
    const save = screen.getByRole("button", { name: "Save Halftime score" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("BUF"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("KC"), { target: { value: "-3" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("KC"), { target: { value: "13" } });
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(saveScore).toHaveBeenCalledWith(7, "HALF", 10, 13);
  });

  it("loads a saved score for correction", () => {
    render(<ScoreEntry boardId={7} awayLabel="BUF" homeLabel="KC" scores={[{ period: "Q1", awayScore: 7, homeScore: 0 }]} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Q1/ }));
    expect(screen.getByLabelText("BUF")).toHaveValue("7");
    expect(screen.getByText(/Saving again corrects it/)).toBeInTheDocument();
  });
});

describe("MoneyPage", () => {
  const other = { userId: 9, displayName: "Dana P.", venmo: "dana", zelle: null, paypal: null, deleted: false };
  const row = (over: Partial<PaymentRow>): PaymentRow => ({
    id: 1, kind: "BUY_IN", period: null, direction: "OUT", amountCents: 6000, status: "NOT_PAID",
    sentAt: null, confirmedAt: null, voidedAt: null, note: null, other, ...over,
  });

  async function renderMoney(payments: PaymentRow[], isCommissioner = false) {
    vi.mocked(listBoards).mockResolvedValue({ boards: [], hidden: false });
    vi.mocked(getBoard).mockResolvedValue({
      board: { id: 7, title: "Bills at Chiefs", kickoffAt: "2027-01-24T20:00:00Z", priceCents: 1000, status: "LOCKED", commissionerUserId: 9 },
      me: { userId: 1, isCommissioner, squares: 6 },
      members: [], claims: [], scores: [],
    } as never);
    const m: MoneyView = { status: "LOCKED", isCommissioner, prizes: { ...prizes, refunds: [] }, payments };
    vi.mocked(getMoney).mockResolvedValue(m);
    vi.mocked(paymentAction).mockResolvedValue({});
    render(
      <MemoryRouter initialEntries={["/squares/7/money"]}>
        <Routes><Route path="/squares/:id/money" element={<MoneyPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText("Bills at Chiefs");
  }

  it("the payer sees how to pay and 'I sent it'; the receiver sees 'Got it'", async () => {
    await renderMoney([row({ id: 1 }), row({ id: 2, kind: "PRIZE", period: "Q1", direction: "IN", amountCents: 23_000 })]);
    const owe = screen.getByRole("region", { name: "You owe" });
    expect(within(owe).getByRole("link", { name: "Venmo $60" })).toHaveAttribute("href", "https://venmo.com/u/dana");
    fireEvent.click(within(owe).getByRole("button", { name: "I sent it" }));
    await waitFor(() => expect(paymentAction).toHaveBeenCalledWith(1, "sent"));
    const owed = screen.getByRole("region", { name: "Owed to you" });
    expect(within(owed).getByText("· Q1 prize")).toBeInTheDocument();
    fireEvent.click(within(owed).getByRole("button", { name: "Got it, I’ve been paid" }));
    await waitFor(() => expect(paymentAction).toHaveBeenCalledWith(2, "confirm"));
    expect(screen.getByText("+$170")).toBeInTheDocument(); // owed $230, owes $60
  });

  it("each side can undo only its own step, and a void row has no buttons", async () => {
    await renderMoney([
      row({ id: 1, status: "SENT" }),
      row({ id: 2, direction: "IN", status: "SENT", kind: "PRIZE", period: "Q3" }),
      row({ id: 3, direction: "IN", status: "CONFIRMED", kind: "PRIZE", period: "Q1" }),
      row({ id: 4, status: "VOID", kind: "PRIZE", period: "HALF", note: "Score changed; this prize moved" }),
    ]);
    expect(screen.getByRole("button", { name: "Undo sent" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Got it, I’ve been paid" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo got it" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /sent it|Got it|Undo/ })).toHaveLength(3);
    expect(screen.getByText("Score changed; this prize moved")).toBeInTheDocument();
    expect(screen.getByText("Score changed; this prize moved").closest("li")).toHaveClass("sq-pay--void");
    expect(screen.getAllByRole("listitem").filter((li) => li.classList.contains("sq-pay--void"))).toHaveLength(1);
  });

  it("asks for payment info only from a winner who has none", async () => {
    const { useAuth } = await import("../../../auth/AuthProvider");
    const prize = row({ id: 2, kind: "PRIZE", period: "Q1", direction: "IN" });
    await renderMoney([prize]);
    expect(screen.getByRole("link", { name: "add your payment info" })).toHaveAttribute("href", "/squares/7/pay-info");
    cleanup();
    vi.mocked(useAuth).mockReturnValue({ user: { venmoHandle: "pat" } } as never);
    await renderMoney([prize]);
    expect(screen.queryByRole("link", { name: "add your payment info" })).not.toBeInTheDocument();
  });

  it("the summary leaves out what's already settled and anything void", async () => {
    await renderMoney([
      row({ id: 1, status: "CONFIRMED", amountCents: 5000 }),
      row({ id: 2, status: "SENT", amountCents: 3000 }),
      row({ id: 3, status: "VOID", amountCents: 9000 }),
      row({ id: 4, direction: "IN", kind: "PRIZE", period: "Q1", amountCents: 1000 }),
    ]);
    expect(screen.getByText("You owe", { selector: "span" })).toHaveTextContent("$30");
    expect(screen.getByText("−$20")).toBeInTheDocument();
  });

  it("a payee with no handles gets a plain note instead of pay links", async () => {
    await renderMoney([row({ other: { ...other, venmo: null } })]);
    expect(screen.getByText(/hasn’t added payment info yet/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Venmo/ })).not.toBeInTheDocument();
  });

  it("a payee who deleted their account says so instead of asking you to contact them", async () => {
    const gone = { ...other, displayName: "Deleted player", venmo: null, deleted: true };
    await renderMoney([row({ id: 1, other: gone }), row({ id: 2, kind: "PRIZE", period: "Q1", status: "SENT", other: gone })]);
    expect(screen.getByText("This player deleted their account, so their payment info is gone. Settle this one outside the app.")).toBeInTheDocument();
    expect(screen.getByText(/This player deleted their account, so they can’t tap Got it/)).toBeInTheDocument();
    expect(screen.queryByText(/hasn’t added payment info yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for/)).not.toBeInTheDocument();
    // Your own "I sent it" record still works.
    expect(screen.getByRole("button", { name: "I sent it" })).toBeInTheDocument();
  });

  it("the commissioner sees buy-ins collected and prizes paid out", async () => {
    await renderMoney(
      [
        row({ id: 1, direction: "IN", status: "CONFIRMED", amountCents: 6000 }),
        row({ id: 2, direction: "IN", status: "NOT_PAID", amountCents: 9000 }),
        row({ id: 3, direction: "OUT", kind: "PRIZE", period: "Q1", amountCents: 23_000 }),
        row({ id: 4, direction: "IN", status: "VOID", amountCents: 5000 }),
      ],
      true,
    );
    expect(screen.getByText("$60 of $150")).toBeInTheDocument();
    expect(screen.getByText("$0 of $230")).toBeInTheDocument();
  });
});
