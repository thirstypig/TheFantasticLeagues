/**
 * Navigation model for the five-tab shell. Pure functions, no React: both the
 * desktop and mobile shells render from this so they cannot drift apart.
 */

export type PrimaryTabKey = "today" | "myTeam" | "players" | "league" | "archive" | "squares";
export type NavLink = { to: string; label: string };
export type NavSection = { title: string; links: NavLink[] };

export function buildPrimaryTabs(args: {
  myTeamCode: string | null | undefined;
  /** Someone here only for Football Squares (see useSquaresOnly) gets just that tab. */
  squaresOnly?: boolean;
}): { key: PrimaryTabKey; label: string; to: string }[] {
  const { myTeamCode, squaresOnly } = args;
  if (squaresOnly) return [{ key: "squares", label: "Squares", to: "/squares" }];
  return [
    { key: "today", label: "Today", to: "/" },
    { key: "myTeam", label: "My Team", to: myTeamCode ? `/teams/${myTeamCode}` : "/teams" },
    { key: "players", label: "Players", to: "/players" },
    { key: "league", label: "League", to: "/league" },
    // Every past OGBA season and the trophy case, open to all owners (2026-11-23).
    { key: "archive", label: "Archive", to: "/archive" },
  ];
}

const LEAGUE_PREFIXES = [
  "/league",
  "/more",
  "/season",
  "/activity",
  "/trades",
  "/transactions",
  "/teams",
  "/rules",
  "/payouts",
  "/matchup",
  "/commissioner",
  "/auction",
  "/draft",
  "/leagues/",
  "/period",
];

function isUnder(pathname: string, prefix: string): boolean {
  if (prefix.endsWith("/")) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(`${prefix}-`);
}

/** Which primary tab is active for a path, or null when the page belongs to no tab. */
/**
 * Football Squares is a separate game: its pages get their own frame (one
 * Squares tab, no league name or switcher) for everyone, not only for
 * squares-only people.
 */
export function isSquaresPath(pathname: string): boolean {
  return pathname === "/squares" || pathname.startsWith("/squares/");
}

export function activeTabFor(
  pathname: string,
  myTeamCode: string | null | undefined,
): PrimaryTabKey | null {
  if (pathname === "/") return "today";
  if (pathname === "/my-team") return "myTeam";
  // No team: the My Team tab itself points at /teams, so it owns that path.
  if (!myTeamCode && pathname === "/teams") return "myTeam";
  if (myTeamCode) {
    const own = `/teams/${myTeamCode}`;
    if (pathname === own || pathname.startsWith(`${own}/`)) return "myTeam";
  }
  if (pathname === "/players" || pathname.startsWith("/players/")) return "players";
  if (pathname === "/archive" || pathname.startsWith("/archive/")) return "archive";
  if (pathname === "/squares" || pathname.startsWith("/squares/")) return "squares";
  if (LEAGUE_PREFIXES.some((p) => isUnder(pathname, p))) return "league";
  return null;
}

export function buildLeagueSections(args: {
  leagueId: number | null;
  draftMode: "AUCTION" | "DRAFT" | null | undefined;
  seasonStatus: string | null | undefined;
  canAuction: boolean;
  canViewAuctionResults: boolean;
  canKeepers: boolean;
  isH2H: boolean;
  canAccessCommissioner: boolean;
}): NavSection[] {
  const {
    leagueId, draftMode, seasonStatus, canAuction, canViewAuctionResults,
    canKeepers, isH2H, canAccessCommissioner,
  } = args;

  const leagueLinks: NavLink[] = [
    { to: "/season", label: "Standings" },
    { to: "/teams", label: "Teams" },
    { to: "/activity", label: "Activity" },
    { to: "/trades", label: "Trades" },
  ];
  if (isH2H) leagueLinks.push({ to: "/matchup", label: "Matchup" });

  const draftLinks: NavLink[] = [];
  if (draftMode === "AUCTION" && canAuction) {
    draftLinks.push({ to: "/auction", label: "Auction" });
  }
  if (draftMode === "AUCTION" && canViewAuctionResults) {
    draftLinks.push({ to: "/auction-results", label: "Auction results" });
    draftLinks.push({ to: "/auction-values", label: "Auction values" });
  }
  if (draftMode === "DRAFT") {
    if (seasonStatus === "DRAFT") {
      draftLinks.push({ to: "/draft", label: "Snake draft" });
    } else if (seasonStatus === "IN_SEASON" || seasonStatus === "COMPLETED") {
      draftLinks.push({ to: "/draft-results", label: "Draft results" });
    }
  }
  if (canKeepers && leagueId) {
    draftLinks.push({ to: `/leagues/${leagueId}/keepers`, label: "Keepers" });
  }

  const sections: NavSection[] = [{ title: "League", links: leagueLinks }];
  if (draftLinks.length > 0) sections.push({ title: "Draft", links: draftLinks });
  sections.push({
    title: "Rules & money",
    links: [
      { to: "/rules", label: "Rules" },
      { to: "/payouts", label: "Payouts" },
      { to: "/archive", label: "Archive" },
    ],
  });
  if (canAccessCommissioner && leagueId) {
    sections.push({
      title: "Commissioner",
      links: [{ to: `/commissioner/${leagueId}`, label: "Commissioner" }],
    });
  }
  return sections;
}

/**
 * Pages still routed but hidden from owners, linked only from the admin page,
 * in labeled groups. "Test pages" are mock-ups with made-up data (site admins
 * only, behind TestPageGate), kept apart so nobody mistakes them for real ones.
 */
export const ADMIN_SECTIONS: NavSection[] = [
  {
    title: "Admin tools",
    links: [
      { to: "/admin/users", label: "Admin Users" },
      { to: "/admin/reports", label: "Admin Reports" },
    ],
  },
  {
    title: "Archive",
    links: [
      { to: "/archive/player-check", label: "Player check" },
      { to: "/archive/player-check/access", label: "Who can help" },
    ],
  },
  {
    title: "Hidden from owners",
    links: [
      { to: "/ai", label: "AI" },
      { to: "/analytics", label: "Analytics" },
      { to: "/weekly-report", label: "Weekly Report" },
      { to: "/board", label: "Board" },
      { to: "/draft-report", label: "Draft Report" },
      { to: "/community", label: "Community" },
    ],
  },
  {
    title: "Test pages (sample data)",
    links: [
      { to: "/nba", label: "NBA" },
      { to: "/nfl", label: "NFL" },
    ],
  },
  {
    title: "Product & docs",
    links: [
      { to: "/concepts", label: "Concepts" },
      { to: "/roadmap", label: "Roadmap" },
      { to: "/todo", label: "Todo" },
      { to: "/docs", label: "Docs" },
      { to: "/tech", label: "Under the Hood" },
      { to: "/status", label: "Status" },
      { to: "/changelog", label: "Changelog" },
    ],
  },
];

/** Every hidden page, flat. */
export const ADMIN_LINKS: NavLink[] = ADMIN_SECTIONS.flatMap((s) => s.links);

/**
 * The account menu. `squares` adds Football Squares for someone the server lets
 * in who also has the league tabs (a squares-only person already has the
 * Squares tab, so they don't get it twice). `baseball` is the way back from
 * the Squares frame to the league pages, for people who have them.
 */
export function ACCOUNT_LINKS(isAdmin: boolean, squares = false, baseball = false): NavLink[] {
  const links: NavLink[] = [
    { to: "/profile", label: "Profile" },
    ...(squares ? [{ to: "/squares", label: "Football Squares" }] : []),
    ...(baseball ? [{ to: "/", label: "Fantasy baseball" }] : []),
    { to: "/guide", label: "Help & Guide" },
    { to: "/about", label: "About" },
  ];
  if (isAdmin) {
    links.push({ to: "/admin", label: "Admin" });
    links.push({ to: "/admin/style-bible", label: "Style Bible" });
  }
  return links;
}

// Pages a squares-only person may open: Squares, their account and help, and
// the ways into a fantasy league (an invite link, creating one, browsing).
const SQUARES_ONLY_PATHS = ["/squares", "/profile", "/guide", "/about", "/join", "/create-league", "/discover"];

export function squaresOnlyPathAllowed(pathname: string): boolean {
  return SQUARES_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
