import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("../../../auth/AuthProvider", () => ({ useAuth: vi.fn() }));
vi.mock("../../../contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("../../../lib/supabase", () => ({ supabase: { auth: { signInWithOtp: vi.fn(async () => ({ error: null })) } } }));
vi.mock("../api", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../api");
  return { ...actual, listBoards: vi.fn(), getInvite: vi.fn(), joinBoard: vi.fn() };
});

import { useAuth } from "../../../auth/AuthProvider";
import { getInvite, joinBoard, listBoards } from "../api";
import { ApiError } from "../../../api/base";
import { SquaresGate } from "../components/parts";
import JoinBoard from "../pages/JoinBoard";

const TOKEN = "abc123";
const preview = {
  title: "NYG at DET", sport: "NFL", awayTeam: "New York Giants", homeTeam: "Detroit Lions",
  awayAbbr: "NYG", homeAbbr: "DET", awayLogoUrl: null, homeLogoUrl: null,
  kickoffAt: "2026-12-28T22:15:00Z", gridSize: 10, priceCents: 1000, maxSquaresPerUser: 3,
  payoutSplit: [25, 25, 25, 25], squaresLeft: 97, status: "OPEN",
};

function renderJoin() {
  return render(
    <MemoryRouter initialEntries={[`/squares/join/${TOKEN}`]}>
      <Routes>
        <Route path="/squares/join/:token" element={<JoinBoard />} />
        <Route path="/squares/:id/pay-info" element={<p>pay info page</p>} />
        <Route path="/squares/:id" element={<p>board page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("SquaresGate", () => {
  it("says Not available when the server answers 404", async () => {
    vi.mocked(listBoards).mockRejectedValue(new ApiError({ message: "Not found", status: 404, url: "/api/squares/boards", requestId: null, body: { error: "Not found" } }));
    render(<MemoryRouter><SquaresGate><p>inside</p></SquaresGate></MemoryRouter>);
    expect(await screen.findByText("Not available")).toBeInTheDocument();
    expect(screen.queryByText("inside")).not.toBeInTheDocument();
  });

  it("shows the test-page note only while Squares is hidden", async () => {
    vi.mocked(listBoards).mockResolvedValue({ boards: [], hidden: true });
    const { unmount } = render(<MemoryRouter><SquaresGate><p>inside</p></SquaresGate></MemoryRouter>);
    expect(await screen.findByText("inside")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(/Test page/);
    unmount();

    vi.mocked(listBoards).mockResolvedValue({ boards: [], hidden: false });
    render(<MemoryRouter><SquaresGate><p>inside</p></SquaresGate></MemoryRouter>);
    expect(await screen.findByText("inside")).toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});

describe("JoinBoard", () => {
  it("signed out: shows the board and the email form, joins nobody", async () => {
    vi.mocked(useAuth).mockReturnValue({ user: null } as never);
    vi.mocked(getInvite).mockResolvedValue(preview as never);
    renderJoin();
    expect(await screen.findByText("You’re invited to a squares board")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toBeInTheDocument();
    expect(joinBoard).not.toHaveBeenCalled();
  });

  it("back from the email: joins under the name typed before, then asks how to get paid", async () => {
    localStorage.setItem(`squares:join:${TOKEN}`, "Pat Guest");
    vi.mocked(useAuth).mockReturnValue({ user: { name: "pat", venmoHandle: null } } as never);
    vi.mocked(getInvite).mockResolvedValue(preview as never);
    vi.mocked(joinBoard).mockResolvedValue({ boardId: 7, joined: true });
    renderJoin();
    expect(await screen.findByText("pay info page")).toBeInTheDocument();
    expect(joinBoard).toHaveBeenCalledTimes(1);
    expect(joinBoard).toHaveBeenCalledWith(TOKEN, "Pat Guest");
    expect(localStorage.getItem(`squares:join:${TOKEN}`)).toBeNull();
  });

  it("signed out with a name waiting: still waits for the email link", async () => {
    localStorage.setItem(`squares:join:${TOKEN}`, "Pat Guest");
    vi.mocked(useAuth).mockReturnValue({ user: null } as never);
    vi.mocked(getInvite).mockResolvedValue(preview as never);
    renderJoin();
    expect(await screen.findByRole("button", { name: "Email me a sign-in link" })).toBeInTheDocument();
    expect(joinBoard).not.toHaveBeenCalled();
  });

  it("joins once even if sign-in refreshes the user while the join is in flight", async () => {
    localStorage.setItem(`squares:join:${TOKEN}`, "Pat Guest");
    vi.mocked(useAuth).mockReturnValue({ user: { name: "pat" } } as never);
    vi.mocked(getInvite).mockResolvedValue(preview as never);
    vi.mocked(joinBoard).mockReturnValue(new Promise(() => {}));
    const view = renderJoin();
    await waitFor(() => expect(joinBoard).toHaveBeenCalledTimes(1));
    // The auth provider hands out a fresh user object after its profile refresh.
    vi.mocked(useAuth).mockReturnValue({ user: { name: "pat", venmoHandle: null } } as never);
    view.rerender(
      <MemoryRouter initialEntries={[`/squares/join/${TOKEN}`]}>
        <Routes><Route path="/squares/join/:token" element={<JoinBoard />} /></Routes>
      </MemoryRouter>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(joinBoard).toHaveBeenCalledTimes(1);
  });

  it("someone already on the board, or with a payment handle, goes straight to the board", async () => {
    localStorage.setItem(`squares:join:${TOKEN}`, "Pat Guest");
    vi.mocked(useAuth).mockReturnValue({ user: { name: "pat", venmoHandle: "pat" } } as never);
    vi.mocked(getInvite).mockResolvedValue(preview as never);
    vi.mocked(joinBoard).mockResolvedValue({ boardId: 7, joined: true });
    renderJoin();
    expect(await screen.findByText("board page")).toBeInTheDocument();
  });

  it("signed in without a pending name: waits for the Join button", async () => {
    vi.mocked(useAuth).mockReturnValue({ user: { name: "Alex Chen" } } as never);
    vi.mocked(getInvite).mockResolvedValue(preview as never);
    renderJoin();
    expect(await screen.findByRole("button", { name: "Join and pick squares" })).toBeEnabled();
    await waitFor(() => expect(screen.getByLabelText(/Your name/)).toHaveValue("Alex Chen"));
    expect(joinBoard).not.toHaveBeenCalled();
  });

  it("a dead link says so", async () => {
    vi.mocked(useAuth).mockReturnValue({ user: null } as never);
    vi.mocked(getInvite).mockRejectedValue(new Error("404"));
    renderJoin();
    expect(await screen.findByText("This invite link isn’t valid")).toBeInTheDocument();
  });
});
