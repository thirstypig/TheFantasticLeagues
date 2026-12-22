import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

type U = { id: number; isAdmin: boolean; memberships: { leagueId: string; role: string }[] } | null;
let user: U = null;
let loading = false;
vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ user, loading }) }));
vi.mock("../../api/base", () => ({ API_BASE: "/api", fetchJsonApi: vi.fn() }));

import { fetchJsonApi } from "../../api/base";
import { resetSquaresOnlyProbes } from "../../hooks/useSquaresOnly";
import { SquaresOnlyFrame } from "../SquaresOnlyFrame";
import { activeTabFor, buildPrimaryTabs, squaresOnlyPathAllowed } from "../../lib/navModel";

const stranger = { id: 7, isAdmin: false, memberships: [] };
const owner = { id: 8, isAdmin: false, memberships: [{ leagueId: "20", role: "OWNER" }] };

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SquaresOnlyFrame>
        <Routes>
          <Route path="/" element={<p>Today page</p>} />
          <Route path="/squares" element={<p>Squares home</p>} />
          <Route path="/squares/:id/money" element={<p>Money</p>} />
          <Route path="/join/:code" element={<p>Join league</p>} />
          <Route path="/season" element={<p>Standings</p>} />
        </Routes>
      </SquaresOnlyFrame>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetSquaresOnlyProbes();
  vi.mocked(fetchJsonApi).mockReset();
  loading = false;
});

describe("squares-only frame", () => {
  it("sends a no-league person Squares is open to from / to their boards", async () => {
    user = stranger;
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [], hidden: true });
    renderAt("/");
    expect(screen.queryByText("Today page")).not.toBeInTheDocument(); // not even while asking
    expect(await screen.findByText("Squares home")).toBeInTheDocument();
    expect(fetchJsonApi).toHaveBeenCalledWith("/api/squares/boards");
  });

  it("shows Not available on league pages, but lets Squares and league invites through", async () => {
    user = stranger;
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    const { unmount } = renderAt("/season");
    expect(await screen.findByRole("heading", { name: "Not available" })).toBeInTheDocument();
    expect(screen.queryByText("Standings")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to your squares boards" })).toHaveAttribute("href", "/squares");
    unmount();
    renderAt("/squares/4/money");
    expect(await screen.findByText("Money")).toBeInTheDocument();
    renderAt("/join/abc");
    expect(await screen.findByText("Join league")).toBeInTheDocument();
  });

  it("leaves a stranger alone while Squares is hidden from them (server 404)", async () => {
    user = stranger;
    vi.mocked(fetchJsonApi).mockRejectedValue(new Error("404"));
    renderAt("/");
    expect(await screen.findByText("Today page")).toBeInTheDocument();
  });

  it("never asks for league members or admins", async () => {
    user = owner;
    renderAt("/");
    expect(screen.getByText("Today page")).toBeInTheDocument();
    user = { ...stranger, id: 9, isAdmin: true };
    renderAt("/season");
    expect(screen.getByText("Standings")).toBeInTheDocument();
    await waitFor(() => expect(fetchJsonApi).not.toHaveBeenCalled());
  });

  it("keeps a league member's page up while sign-in refreshes in the background", () => {
    user = owner;
    loading = true; // the hourly token refresh re-fetches /me
    renderAt("/");
    expect(screen.getByText("Today page")).toBeInTheDocument();
  });

  it("asks once per person, however many parts of the shell want to know", async () => {
    user = stranger;
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderAt("/");
    renderAt("/squares");
    await screen.findAllByText("Squares home");
    expect(fetchJsonApi).toHaveBeenCalledTimes(1);
  });
});

describe("nav model for squares-only", () => {
  it("has just the Squares tab, and /squares pages light it up", () => {
    expect(buildPrimaryTabs({ myTeamCode: null, squaresOnly: true })).toEqual([{ key: "squares", label: "Squares", to: "/squares" }]);
    expect(buildPrimaryTabs({ myTeamCode: "DDG" }).map((t) => t.key)).toEqual(["today", "myTeam", "players", "league", "archive"]);
    expect(activeTabFor("/squares/4/money", null)).toBe("squares");
  });

  it("allows only Squares, account, help and the ways into a league", () => {
    for (const p of ["/squares", "/squares/new", "/profile", "/guide/faq", "/about", "/join/x1", "/create-league", "/discover"]) {
      expect(squaresOnlyPathAllowed(p)).toBe(true);
    }
    for (const p of ["/", "/season", "/teams/DDG", "/players", "/archive", "/admin", "/squaresx", "/joint"]) {
      expect(squaresOnlyPathAllowed(p)).toBe(false);
    }
  });
});
