import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AuroraShell, { leagueOptionLabel } from "../AuroraShell";
import { fetchJsonApi } from "../../../api/base";
import { resetSquaresOnlyProbes } from "../../../hooks/useSquaresOnly";

// The Squares probe: rejected (Squares hidden from this person) unless a test says otherwise.
vi.mock("../../../api/base", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("../../../api/base")),
  fetchJsonApi: vi.fn(() => Promise.reject(new Error("404"))),
}));

let isAdmin = false;
let memberships: { leagueId: string; role: string }[] = [{ leagueId: "20", role: "OWNER" }];

vi.mock("../../../contexts/ThemeContext", () => ({
  useTheme: () => ({ theme: "light", preference: "system", setPreference: vi.fn(), toggleTheme: vi.fn() }),
}));
vi.mock("../../../contexts/LeagueContext", () => ({
  useLeague: () => ({
    leagueId: 20,
    setLeagueId: vi.fn(),
    leagues: [
      { id: 20, name: "OGBA", season: 2026, access: { type: "MEMBER", role: "OWNER" } },
      { id: 1, name: "OGBA", season: 2025, access: { type: "MEMBER", role: "OWNER" } },
    ],
    draftMode: null,
    myTeamCode: "LDY",
    currentSeason: 2026,
  }),
}));
vi.mock("../../../auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: 1, email: "j@x.com", isAdmin, memberships }, logout: vi.fn() }),
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuroraShell>
        <div />
      </AuroraShell>
    </MemoryRouter>,
  );
}

describe("AuroraShell left rail", () => {
  beforeEach(() => {
    isAdmin = false;
    memberships = [{ leagueId: "20", role: "OWNER" }];
    resetSquaresOnlyProbes();
    vi.mocked(fetchJsonApi).mockReset();
    vi.mocked(fetchJsonApi).mockImplementation(() => Promise.reject(new Error("404")));
  });

  it("account popover offers Football Squares when the server lets them in", async () => {
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(await screen.findByRole("button", { name: "Football Squares" })).toBeInTheDocument();
  });

  it("a squares-only person doesn't get Football Squares twice (it's already their tab)", async () => {
    memberships = [];
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderAt("/squares");
    const rail = screen.getByRole("navigation", { name: "Main navigation" });
    await waitFor(() => expect(within(rail).getAllByRole("link").map((l) => l.textContent)).toEqual(["Squares"]));
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(screen.getByRole("button", { name: "Profile" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Football Squares" })).toBeNull();
  });

  it("account popover has no Football Squares while Squares is hidden from them", async () => {
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    await waitFor(() => expect(fetchJsonApi).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("button", { name: "Football Squares" })).toBeNull();
  });

  it("Squares pages get the Squares frame for league members too: no league tabs or league name", async () => {
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderAt("/squares/new");
    const rail = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(rail).getAllByRole("link").map((l) => l.textContent)).toEqual(["Squares"]);
    expect(screen.getByText("Football Squares")).toBeInTheDocument();
    expect(screen.queryByText(/OGBA/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    // The way back to baseball, and no league switcher inside Squares.
    expect(screen.getByRole("button", { name: "Fantasy baseball" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "OGBA · 2026" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Football Squares" })).toBeNull();
  });

  it("leaving Squares brings the league frame back (no baseball link off Squares pages)", () => {
    renderAt("/league");
    const rail = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(rail).getAllByRole("link")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(screen.queryByRole("button", { name: "Fantasy baseball" })).toBeNull();
  });

  it("a squares-only person gets no baseball link (they have no league)", async () => {
    memberships = [];
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderAt("/squares");
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    await waitFor(() => expect(fetchJsonApi).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("button", { name: "Fantasy baseball" })).toBeNull();
  });

  it("publishes zero shell insets (no top bar, no bottom bar on desktop)", () => {
    const { container } = renderAt("/");
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.getPropertyValue("--shell-top-inset")).toBe("0px");
    expect(root.style.getPropertyValue("--shell-bottom-inset")).toBe("0px");
  });

  it("lets the nav region scroll so short windows never clip the account button", () => {
    renderAt("/");
    const rail = screen.getByRole("navigation", { name: "Main navigation" });
    expect(rail.style.overflowY).toBe("auto");
    expect(screen.getByRole("button", { name: "Account menu" })).toBeInTheDocument();
  });

  it("has exactly 5 tab links in spec order", () => {
    renderAt("/");
    const rail = screen.getByRole("navigation", { name: "Main navigation" });
    const links = within(rail).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Today", "My Team", "Players", "League", "Archive"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/", "/teams/LDY", "/players", "/league", "/archive"]);
  });

  it("renders no sport or hidden-page links", () => {
    renderAt("/");
    for (const name of ["MLB", "NFL", "NBA", "AI", "Board", "More"]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("marks League current on /season", () => {
    renderAt("/season");
    expect(screen.getByRole("link", { name: "League" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Today" })).not.toHaveAttribute("aria-current");
  });

  it("account popover hides Admin for non-admins", () => {
    isAdmin = false;
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(screen.getByRole("button", { name: "Profile" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Help & Guide" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Admin" })).toBeNull();
  });

  it("account popover shows Admin for admins", () => {
    isAdmin = true;
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(screen.getByRole("button", { name: "Admin" })).toBeInTheDocument();
  });
});

describe("Switch League labels", () => {
  it("names each league with its season so same-named years are told apart", () => {
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(screen.getByRole("button", { name: "OGBA · 2026" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "OGBA · 2025" })).toBeInTheDocument();
  });

  it("falls back to the bare name when a league has no season", () => {
    expect(leagueOptionLabel({ name: "OGBA", season: null })).toBe("OGBA");
  });
});
