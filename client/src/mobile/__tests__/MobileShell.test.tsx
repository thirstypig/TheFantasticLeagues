/**
 * MobileShell — bottom tab bar, account sheet, no drawer.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MobileShell } from "../MobileShell";
import { fetchJsonApi } from "../../api/base";
import { resetSquaresOnlyProbes } from "../../hooks/useSquaresOnly";

const logout = vi.fn().mockResolvedValue(undefined);
let isAdmin = false;
let memberships: { leagueId: string; role: string }[] = [{ leagueId: "20", role: "OWNER" }];

vi.mock("../../contexts/ThemeContext", () => ({
  useTheme: () => ({ theme: "light", preference: "system", setPreference: vi.fn(), toggleTheme: vi.fn() }),
}));

vi.mock("../../contexts/LeagueContext", () => ({
  useLeague: () => ({
    leagueId: 20,
    leagues: [{ id: 20, name: "OGBA", access: { type: "MEMBER", role: "OWNER" } }],
    myTeamId: 101,
    myTeamCode: "LDY",
  }),
}));

// TodayPage (the mobile "/" page) — keep it off the network.
vi.mock("../../pages/today/useTodayData", () => ({
  useTodayData: () => ({
    standings: { status: "loading" },
    periods: { status: "loading" },
    wirePeriod: { status: "loading" },
    tonight: { status: "loading" },
    news: { status: "loading" },
  }),
}));

vi.mock("../../api/base", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("../../api/base")),
  fetchJsonApi: vi.fn(() => Promise.reject(new Error("not stubbed"))),
}));

vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: 1, isAdmin, memberships }, loading: false, logout }),
}));

function renderShell(pathname = "/ai") {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <MobileShell>
        <div data-testid="page-content">Content</div>
      </MobileShell>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  isAdmin = false;
  memberships = [{ leagueId: "20", role: "OWNER" }];
  logout.mockClear();
  resetSquaresOnlyProbes();
  vi.mocked(fetchJsonApi).mockReset();
  vi.mocked(fetchJsonApi).mockImplementation(() => Promise.reject(new Error("not stubbed")));
});

describe("MobileShell — bottom tab bar", () => {
  it("renders the five tabs", () => {
    renderShell();
    const bar = screen.getByTestId("mobile-tab-bar");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Today", "My Team", "Players", "League", "Archive",
    ]);
  });

  it("marks League active on a team that is not mine", () => {
    renderShell("/teams/SKD");
    const bar = screen.getByTestId("mobile-tab-bar");
    expect(bar.querySelector('[data-tab-key="league"]')?.getAttribute("aria-current")).toBe("page");
    expect(bar.querySelector('[data-tab-key="myTeam"]')?.getAttribute("aria-current")).toBeNull();
  });

  it("pads the content so the bar never covers it", () => {
    renderShell();
    const content = screen.getByTestId("mobile-content");
    expect(content.style.paddingBottom).toContain("64px");
    expect(content.style.paddingBottom).toContain("env(safe-area-inset-bottom)");
    expect(content).toContainElement(screen.getByTestId("page-content"));
  });
});

describe("MobileShell — bottom/top insets for pages with fixed or full-height UI", () => {
  it("publishes --shell-bottom-inset (tab bar + safe area) and --shell-top-inset (top bar)", () => {
    renderShell();
    const root = screen.getByTestId("mobile-shell");
    expect(root.style.getPropertyValue("--shell-bottom-inset")).toBe("calc(64px + env(safe-area-inset-bottom))");
    expect(root.style.getPropertyValue("--shell-top-inset")).toBe("50px");
  });

  it("also publishes them on <html> so portal-level UI (toasts) sees them, and cleans up", () => {
    const { unmount } = renderShell();
    const html = document.documentElement.style;
    expect(html.getPropertyValue("--shell-bottom-inset")).toBe("calc(64px + env(safe-area-inset-bottom))");
    expect(html.getPropertyValue("--shell-top-inset")).toBe("50px");
    unmount();
    expect(html.getPropertyValue("--shell-bottom-inset")).toBe("");
    expect(html.getPropertyValue("--shell-top-inset")).toBe("");
  });
});

describe("MobileShell — no drawer, no theme toggle", () => {
  it("has no navigation-menu button or dialog", () => {
    renderShell();
    expect(screen.queryByLabelText("Open navigation menu")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders no theme toggle", () => {
    renderShell();
    expect(
      screen.queryAllByRole("button", { name: /switch to (light|dark) theme|light theme|dark theme/i, hidden: true }),
    ).toHaveLength(0);
  });
});

describe("MobileShell — account sheet", () => {
  it("is closed until the Account button is pressed", () => {
    renderShell();
    expect(screen.queryByRole("dialog", { name: /account/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Account" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("lists Profile, Help & Guide, About and Sign out for an owner", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const sheet = screen.getByRole("dialog", { name: /account/i });
    expect(within(sheet).getByRole("link", { name: "Profile" }).getAttribute("href")).toBe("/profile");
    expect(within(sheet).getByRole("link", { name: "Help & Guide" }).getAttribute("href")).toBe("/guide");
    expect(within(sheet).getByRole("link", { name: "About" }).getAttribute("href")).toBe("/about");
    expect(within(sheet).queryByRole("link", { name: "Admin" })).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("has no Football Squares while Squares is hidden from them", async () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    await waitFor(() => expect(fetchJsonApi).toHaveBeenCalled());
    await Promise.resolve();
    expect(within(screen.getByRole("dialog", { name: /account/i })).queryByRole("link", { name: "Football Squares" })).toBeNull();
  });

  it("adds Football Squares when the server lets them in", async () => {
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const sheet = screen.getByRole("dialog", { name: /account/i });
    expect((await within(sheet).findByRole("link", { name: "Football Squares" })).getAttribute("href")).toBe("/squares");
  });

  it("a squares-only person doesn't get Football Squares twice (it's already their tab)", async () => {
    memberships = [];
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderShell();
    const bar = screen.getByTestId("mobile-tab-bar");
    await waitFor(() => expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Squares"]));
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const sheet = screen.getByRole("dialog", { name: /account/i });
    expect(within(sheet).queryByRole("link", { name: "Football Squares" })).toBeNull();
  });

  it("on Squares pages a league member gets the Squares frame and a way back to baseball", async () => {
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderShell("/squares/new");
    const bar = screen.getByTestId("mobile-tab-bar");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Squares"]);
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const sheet = screen.getByRole("dialog", { name: /account/i });
    expect(within(sheet).getByRole("link", { name: "Fantasy baseball" }).getAttribute("href")).toBe("/");
    expect(within(sheet).queryByRole("link", { name: "Football Squares" })).toBeNull();
  });

  it("has no baseball link off Squares pages", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(within(screen.getByRole("dialog", { name: /account/i })).queryByRole("link", { name: "Fantasy baseball" })).toBeNull();
  });

  it("adds Admin for an admin", () => {
    isAdmin = true;
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const sheet = screen.getByRole("dialog", { name: /account/i });
    expect(within(sheet).getByRole("link", { name: "Admin" }).getAttribute("href")).toBe("/admin");
  });

  it("moves focus into the sheet when it opens", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const sheet = screen.getByRole("dialog", { name: /account/i });
    expect(sheet.contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /account/i })).toBeNull();
  });

  it("closes when the scrim is clicked", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByTestId("account-sheet-scrim"));
    expect(screen.queryByRole("dialog", { name: /account/i })).toBeNull();
  });

  it("closes after following a link", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("link", { name: "Profile" }));
    expect(screen.queryByRole("dialog", { name: /account/i })).toBeNull();
  });

  it("signs out through the auth provider", async () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(logout).toHaveBeenCalledTimes(1);
  });
});

describe("MobileShell — routes", () => {
  it("a squares-only person gets just the Squares tab and never sees the Today twin page", async () => {
    memberships = [];
    vi.mocked(fetchJsonApi).mockResolvedValue({ boards: [] });
    renderShell("/");
    expect(screen.queryByRole("heading", { level: 1, name: "Today" })).not.toBeInTheDocument();
    const bar = screen.getByTestId("mobile-tab-bar");
    await waitFor(() => expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Squares"]));
    expect(screen.queryByRole("heading", { level: 1, name: "Today" })).not.toBeInTheDocument();
  });

  it("renders TodayPage at /", () => {
    renderShell("/");
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    expect(screen.queryByTestId("page-content")).toBeNull();
  });
});
