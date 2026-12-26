# The Fantastic Leagues (FBST)

## Current Status

Fantasy baseball for the dozen-owner, auction-draft, keeper-league crowd that Yahoo and ESPN never really served. **The app is live for OGBA** — the 2026 season is over (season-end audit DOC-026 closed exact). **Past-seasons archive (2003–2025):** live in prod (#537–#557). Pipeline = parse → match → eligibility audit → load, all under `server/src/scripts/archive/` and driven by `workbook-manifest.json`; loaders are dry-run by default and James runs `--apply` against prod via `scripts/with-prod-db.sh` (from `server/`). Current parsed data: `../archive-work/out5`, player check `../archive-work/match5` (outside the repo: workbooks and owner names never get committed). `HistoricalPlayerMatch` is the single source of "which MLB player is this name" (rules in `server/src/lib/archive/playerReview.ts`); a re-run never overwrites a person's decision and removes only undecided names. Who may decide: `FranchiseMembership.archiveAudit` (NONE / OWN_TEAM / ALL), set by a site admin at `/archive/player-check/access`; ALL = final say within that franchise, OWN_TEAM = teams owned in the franchise's latest league (`features/archive/auditAccess.ts`). Player check is the third Archive tab, shown only to people with access (#556); it opens with a plain-English guide for the commissioner and owners (`components/PlayerCheckGuide.tsx`, #560) and a "Decide the next name" button (#559). Re-scoring is on hold until the rosters are complete (James, 2026-11-25): don't run or propose it before then. A trial re-score (untracked, never committed: `server/src/lib/archive/archiveScoring.ts` + `scripts/archive/score-archive-seasons.ts`) fit best with: sheet k = the roster that played period k, a period ending the Saturday before the Sunday meeting, NL games only. Five seasons have a missing or duplicated meeting sheet in every workbook copy (2006, 2007, 2009, 2018, 2020): found by counting roster changes between consecutive sheets (a normal meeting has 20–50, so almost 0 next to about double = a missing sheet); each season page names it in a callout, a line per team and a tag on the affected meeting header (`MISSING_MEETING_NOTES` in `features/archive/lib/seasonView.ts`, #562). Trap: manifest `_note`s can be stale (2020's "Sept 23 sheet empty in every copy" was false for the copy actually read, and shipped a wrong note once); derive gap claims from the loaded roster counts, not from a note. Answered from the data (Kent can still overrule): 2012 DDG total = 394.5 (the period rows; 349.5 is a typo); 2008 keeps the final roster from the 2009 workbook (it fits the recorded last-period points better than 2008's own sheet). Each season page offers the commissioner's original workbook (`sourceWorkbooks.ts`: one per year, private Storage bucket `archive-workbooks`, SHA-256 re-checked on every download). Workbook trap: the "End of Season Y" sheet at the front of workbook Y+1 can already include offseason trades (2022 had 4), so prefer workbook Y's own "End of Season" sheet (#557). statsapi trap: a traded player's splits include a combined one, so never sum all splits (`lib/archive/mlbFacts.ts`). Page CSS classes are `apc-*` because `pc-*` belongs to the shared player card. NBA/NFL are admin-only test pages (`TestPageGate`). **Football Squares** (`features/squares`, `/squares`): built and live but hidden (#573–#585) behind `SQUARES_OPEN` / `SQUARES_TESTERS` (Railway env; unset = admins only); launch waits on James (Supabase redirect `/squares/join/**`, sign-in email delivery, then a one-tester dry run). `/squares` pages use the one-tab Squares frame for everyone; league members go back via "Fantasy baseball" in the account menu (#593). Trap: ESPN answers 403 to Railway's IPs, so the browser fetches the game list (parser in `shared/api/espnScoreboard.ts`, server route is only a fallback; CSP allows site.api.espn.com + a.espncdn.com) — `docs/solutions/integration-issues/espn-scoreboard-403-from-railway.md` (#592). **Account deletion** anonymizes in place (`lib/userDeletion.ts`): self-serve for no-league people (#582), site admins for league members (#586, blocked while any of their leagues has a non-COMPLETED season). Never call `prisma.` inside an open `$transaction` (one prod connection): use `tx`, one query at a time. Trap: anything importing `userDeletion.ts` loads `ipHash`, which throws without `IP_HASH_SECRET` and fails CI tests (`docs/solutions/test-failures/iphash-import-chain-fails-tests-without-secret.md`). OGBA league 1 ("OGBA · 2025" in the switcher) has a leftover 2026 season that never ran; remove it with `server/src/scripts/remove-leftover-season.ts` (#587, James runs it) and never close its periods or end it (the script refuses COMPLETED seasons). Ending a season: Commissioner → Season and periods shows "End <year> season" once every period is closed (#594); James ended league 20's 2026 season with it on 2026-12-26. **Current focus: the UX redesign to the Style Bible** (`/admin/style-bible`; screens 1–23). Shipped 2026-11-10/11: A style foundation (#477), B1 league rules + trade window (#478), B2 commissioner (#479), C commissioner rosters (#480), D trades (#481), E players table + player card (#482), team page tidy (#483: one-line rows, Pos/MLB columns, IL Period column, Lineup Intelligence + Weekly Insights hidden but kept on disk). F auction screens 8–11 SHIPPED (#487, 28aee295, live 2026-11-12; plan DOC-041): live bidding, put a player up (server-side my list + auto-put-up on timeout), commissioner bar (targeted undo by rosterId, skip turn, assign), team board/results; engine safety fixes (nominate lock, deferred timeout + "Time is up", DRAFT-only auto-put-up, shared ws upgrade router — the auction socket had never connected); ~6,800 LOC deleted. G live meeting with a clock SHIPPED 2026-11-15 (#499/#502/#504, DOC-042; off until the `meeting.live` rule is turned on in Rules); commissioner voids an overtime fee on the **Money page** (#506; `pages/Commissioner.tsx` is dead/unrouted, don't edit it). Also shipped 2026-11-15/17: roster version guard (#503), season standings in 6 queries (#501), IL stints close on drop + per-league IL events (`ilEventsQuery`, #505), test-flake fixes (#507/#508), todo #304 cache cleanup (#500, #510; `TeamStatsSeason` + `Team.tradeBlockPlayerIds` dropped, confirmed gone in prod 2026-11-18). Open todos: see `todos/` (2026-11-18 sweep filed #320–#331; #320–#327 done on feat/design-review-polish + #522). #319 digest stats line now includes saves. #304 + #316 closed in #510 (live cf732c95); #318 closed: local-only test flakes were a macOS port collision, supertest now connects over [::1]. Phase 3.5 SHIPPED 2026-11-17 (#513, live d1ad7c5b; prod gate: census = leagues 1 + 20 only, both standard 5×5; API before/after showed no number moved). **After every merge, check main's CI run as well as `/api/health`** — Railway deploys regardless of main's CI. **Run `railway run` only from this main checkout** — `tfl-*` worktrees are linked to a different Railway project. **2026 re-score:** NL-only scoring (#485, DOC-040) is merged and LIVE in prod (verified `/api/health` = 7a7e5cad, 2026-11-11). DONE 2026-11-12: "NL players only" ON (one-off script; overview rules lock once a season leaves SETUP, so the Rules screen can't change it mid-season; audit-logged), roster repair applied, rescore applied, trade window = meeting_day, Period 7 closed 2026-11-11 (IL-fee job ran, $0 due). Re-audit vs Kent's workbook: P1–P3, P5, P6 exact; the P4 and P7 one-point pairs are OnRoto errors (MLB = BBRef = FBST, #532); final order identical. **Period close = `server/src/scripts/audit-period-close.ts`** (#535): every scored player's stats vs MLB game logs + every roster move vs OnRoto's saved transaction log (#534), one PASS/FINDINGS; 2026 passes both. OnRoto shows guests no per-period standings, so period points vs OnRoto stay manual (Kent's workbook). `ALERT_EMAIL_TO` set 2026-11-12. **Phase 0 (staging) COMPLETE** · **Phase 1 (MLB snake draft) SHIPPED** (DraftResults page + seed fixture) · **Phase 2 (Multi-sport dashboards) COMPLETE** (NFL + NBA stubs) · **Phase 3 (Scoring Settings) SHIPPED** (UI + Engine + Routes) · **Phase 3.5 (league categories) SHIPPED** (DOC-043: every standings path scores the league's own categories via `server/src/lib/leagueCategories.ts`; categoryEngine.ts deleted). NOTE: Phases 1–3 only went **live in prod on 2026-06-29** — a failed migration (P3009) had frozen Railway deploys for the prior 8 days; verify the latest deploy is `SUCCESS` before recording a feature as live. See `ROADMAP.md` for full roadmap and `docs/WEEK2_PROGRESS.md` for standings refactoring details.

## Status file

STATUS.md is read by Jimmy's claude.ai assistant as the source of truth. Whenever a change affects scope, stack, hosting, URLs, shipped features, open bugs, or next phases, update the relevant STATUS.md section and the Last updated date in the SAME commit as the change. Never leave STATUS.md stale after a push.

## Quick Links

**Reference guides** (detailed runbooks, moved out to keep this file compact):
- **[Feature Modules](docs/guides/feature-modules.md)** — 33 modules, cross-feature imports, adding new features
- **[Testing Strategy](docs/guides/testing-strategy.md)** — Unit/integration tests, configuration, 2633 tests across 36 modules
- **[Code Conventions](docs/guides/conventions.md)** — TypeScript, API auth, error handling, routing, time-aware logic
- **[Database Operations](docs/guides/database-operations.md)** — Migrations, cron jobs, critical columns, best practices
- **[Development Setup](docs/guides/development-setup.md)** — Ports, startup, commands
- **[MCP Servers](docs/guides/mcp-servers.md)** — MLB Data Proxy + FBST App Tools (24 wire-list tools)
- **[AI Analysis System](docs/guides/ai-analysis.md)** — 8 AI features, data sources, prompt guidelines, digest rules
- **[Custom Commands](docs/guides/commands.md)** — /check, /db, /test-new, /ship, etc.
- **[Feedback Loop](docs/guides/feedback-loop.md)** — Session checklists, browser verification, continuous improvement signals

## Project Overview

Fantasy baseball league management tool. Client/server monorepo organized by **feature modules**.

## Tech Stack

### Frontend
- React 18 + React Router v6
- Vite (dev server + bundler)
- TypeScript (strict mode)
- Tailwind CSS + shadcn-style UI primitives
- Supabase JS client (auth sessions)

### Backend
- Node.js + Express
- TypeScript (strict mode, ESM)
- Prisma ORM (PostgreSQL)
- Supabase Admin SDK (JWT verification)
- Zod (request validation)

### Shared
- TypeScript across both client and server
- Vitest (unit + integration tests)
- 33 feature modules under `server/src/features/` (2026-11-18, after the dead `chat` module was deleted); 26 with a same-named client module (the new `subscribers` module's UI lives in the separate `www` marketing repo)

### Infrastructure
- PostgreSQL (Supabase)
- Supabase Auth (Google/Yahoo OAuth, email/password)
- Resend (transactional email for league invites)
- Railway (deployment, unified API + static client at `app.thefantasticleagues.com`)
- Cloudflare (DNS only: `app.` resolves straight to the Railway hostname, so nothing is proxied; marketing site on GitHub Pages)

## Project Structure
```
fbst/
├── client/
│   └── src/
│       ├── features/        # Domain feature modules (see below)
│       ├── pages/           # App-level pages (Home, Guide)
│       ├── components/      # Shared components (AppShell, NavBar, ui/)
│       │   └── ui/          # shadcn-style primitives
│       ├── api/             # Shared API infra (base.ts, types.ts, index.ts barrel)
│       ├── auth/            # AuthProvider (Supabase context)
│       ├── hooks/           # Shared hooks (useAuth)
│       ├── lib/             # Utilities (baseballUtils, supabase client)
│       └── types.ts         # Global client types
├── server/
│   └── src/
│       ├── features/        # Domain feature modules (see below)
│       ├── routes/          # Shared routes (public.ts)
│       ├── middleware/      # Auth middleware (attachUser, requireAuth, requireLeagueRole)
│       ├── lib/             # Infra (prisma, supabase, logger, mlbApi, utils)
│       ├── db/              # Prisma singleton
│       ├── services/        # Shared services (aiAnalysisService)
│       └── types/           # Server-side types
├── prisma/                  # Schema + migrations
├── scripts/                 # One-off data processing scripts
├── docs/                    # Documentation
└── .claude/
    └── commands/            # Custom slash commands (check, db, feature-test, etc.)
```

## Feature Modules

33 modules organized by domain, each with routes, services, pages, and components. See **[Feature Modules guide](docs/guides/feature-modules.md)** for the full catalog, patterns, and cross-feature dependencies.

## Shared Infrastructure (do NOT move into features)
- `shared/api/` — **cross-side Zod schemas** (pilot: `playerSeasonStats.ts`). Both client and server import from here; the inferred type is the single source of truth for the wire format. See `docs/CONTRACT_TESTING.md` for how to add a new schema. Server imports via relative `.js` path (NodeNext), client via `@shared/*` path alias.
- `server/src/middleware/auth.ts` — global auth (attachUser, requireAuth, requireAdmin, requireLeagueRole, requireFranchiseCommissioner)
- `server/src/middleware/seasonGuard.ts` — `requireSeasonStatus(allowedStatuses, leagueIdSource)` — enforces season-phase constraints on write endpoints
- `server/src/lib/` — supabase.ts, prisma.ts, logger.ts, mlbApi.ts, utils.ts, auditLog.ts, emailService.ts, **errorBuffer.ts** (100-entry ring buffer for admin error dashboard, push/list/find with ERR- prefix normalization), **ipHash.ts** (HMAC-SHA256 + /24-/48 truncation, fail-fast if `IP_HASH_SECRET` missing)
- `server/src/db/prisma.ts` — Prisma singleton
- `client/src/auth/AuthProvider.tsx` — global React auth context
- `client/src/api/base.ts` — fetchJsonApi, API_BASE config, **`ApiError` class** (status, url, requestId, ref, detail, body, serverMessage, displayCode()), **`getLastRequestId()`** for cross-effect correlation
- `client/src/api/types.ts` — shared API response/request types
- `client/src/lib/errorBus.ts` — pub/sub error surface; `reportError(err, { source })` normalizes any thrown value; subscribe via `subscribeErrors(listener)`
- `client/src/components/ErrorProvider.tsx` — root-mounted subscriber that renders `<ErrorToast>` stack; must wrap everything in main.tsx
- `client/src/components/ErrorToast.tsx` — dismissible toast showing ERR-prefixed code with click-to-copy, auto-dismiss 12s, hover pauses
- `client/src/components/ErrorBoundary.tsx` — React render-error boundary; calls `getLastRequestId()` + `reportError()` on catch
- `client/src/hooks/useSessionHeartbeat.ts` — 30s visibility-gated heartbeat, BroadcastChannel leader election (one session per browser, not per tab), `fetch({ keepalive: true })` on pagehide (never `sendBeacon` — doesn't support Authorization header). Mounted once in AuthProvider. Returns `{ endSession }` called before logout.
- `server/src/features/sessions/routes.ts` — `POST /api/sessions/start | /heartbeat | /end`. Ownership check: `session.userId === req.user.id` or return 204 (plan R2 — avoid enumeration). Heartbeat rate-limited 20/min per userId, concurrent-session cap 10, credential-stuffing canary at 100/hr. Rollup to UserMetrics on end (plan R5).
- `server/src/features/admin/routes.ts` — `GET /api/admin/users` with pagination (max 200), filters (search / active window / tier), sort (default `lastLoginAt DESC` per plan R14)
- `client/src/components/ui/` — shadcn-style UI primitives (table.tsx has 3-tier density: compact/default/comfortable)
- `client/src/components/ui/SortableHeader.tsx` — accessible sortable header (`<button>` in `<th>`, `aria-sort`, generic `<K extends string>`)
- `client/src/components/ui/ThemedTable.tsx` — ThemedTable supports `density` and `zebra` props
- `client/src/components/AppShell.tsx` — app shell
- `client/src/components/shared/playerCard/` — the player card (bottom sheet on phone, right panel on desktop; NOT a modal). `<PlayerCardProvider>` wraps the app above `MobileLayoutGate`; open it with `usePlayerCard().open(mlbId, { group? })`, `useOpenPlayerCard()` (takes a row with `mlb_id`) or `<PlayerLink mlbId name group? />` (plain text when there is no mlbId). Data from `GET /api/players/:mlbId/card?leagueId=` (windowed splits, last games, next game, fantasy owner). The card root carries `aurora-theme` because it renders outside the shell wrapper. Shared helpers live in `components/shared/playerDetailHelpers.tsx`
- `client/src/components/shared/RosterAlertAccordion.tsx` — shared IL/Minors accordion (used by Home, Team pages); red for IL, amber for Minors
- `client/src/hooks/useRosterStatus.ts` — shared hook for roster status (IL + minors players) with proper TypeScript interface
- `client/src/hooks/usePlayerNews.ts` — shared hook for player news via `GET /api/mlb/player-news` (server-side RSS aggregation)
- `server/src/features/mlb-feed/services/rssParser.ts` — shared RSS XML parser with link URL validation, 5-min TTL cache
- `server/src/features/mlb-feed/digestRoutes.ts` — digest + headlines sub-router (extracted from routes.ts)
- `server/src/features/mlb-feed/scoresRoutes.ts` — scores + transactions + my-players-today + roster-stats-today sub-router (extracted from routes.ts in #147)
- `server/src/features/mlb-feed/playerNewsRoutes.ts` — RSS feed sub-router: /player-news, /trade-rumors, /yahoo-sports, /mlb-news, /espn-news (extracted from routes.ts in #147)
- `client/src/components/shared/StatsTables.tsx` — shared stats tables (used by standings, archive, periods)
- `client/src/contexts/LeagueContext.tsx` — app-wide league context (leagueId, outfieldMode, seasonStatus, myTeamId, leagues list); value memoized, exports `findMyTeam<T>` helper
- `client/src/hooks/useSeasonGating.ts` — `useSeasonGating()` hook returning feature availability flags based on season status
- `client/src/lib/sportConfig.ts` — baseball constants, position utilities, `isPitcher()`, `mapPosition()`, `normalizePosition()`, `getMlbTeamAbbr()`, stat formatting
- `client/src/lib/playerDisplay.ts` — thin re-export layer over `sportConfig.ts` (kept for backwards compatibility)
- `server/src/lib/sportConfig.ts` — server-side baseball constants, position config, default league rules, `OPENING_DAYS` by year
- `server/src/scripts/lib/cli.ts` — shared CLI utilities for scripts (`parseYear`)

## Code Conventions

TypeScript strict mode, ESM imports, Prisma singleton, named exports, auth middleware ordering, error handling + request correlation, time-aware ownership logic. See **[Code Conventions guide](docs/guides/conventions.md)** for details and the deprecated player row enrichment pattern.

## Database

Schema, migrations, cron jobs, critical special columns. See **[Database Operations guide](docs/guides/database-operations.md)** for detailed migration best practices, cron schedules, and the CRITICAL `syncAllPlayers()` preservation rule.

## Development Setup

Ports, startup commands, npm scripts. See **[Development Setup guide](docs/guides/development-setup.md)**.

## Testing

2633 app tests (1664 server main suite + 10 integration [4 draft + 3 IL-fee + 3 standings] in the separate `db-integration` CI job + 962 client) plus 133 MCP tests (83 fbst-app + 50 mlb-data, run separately). The server main suite now also runs the docs-system script tests (`scripts/__tests__/*.test.mjs`, 47 tests) via a `../scripts/**` include. CI runs server and client with `--coverage` and fails below the floors in each `vitest.config.ts`. Unit/integration by feature module, configuration, how to run tests. See **[Testing Strategy guide](docs/guides/testing-strategy.md)**.

## Feedback Loop & Checklists

Session start/end checklists, browser verification, continuous improvement signals. See **[Feedback Loop guide](docs/guides/feedback-loop.md)**.

## Custom Slash Commands

/check, /db, /test-new, /ship, etc. See **[Commands guide](docs/guides/commands.md)**.

## Repo Skills (`.claude/skills/`)

Model-invoked skills committed to the repo, distinct from the user-invoked commands
above. A skill is loaded automatically when its `description` matches the task.

- **`audit-standings`** — reconciles standings against MLB statsapi + FanGraphs OnRoto.
  Invoke it for any standings reconciliation instead of re-deriving the method; it
  carries the check-first ordering of real failure modes (`splits[0]` trades, the
  reconciler's structural blindness under ADR-014, stale PSP outside the 5-day window)
  and the falsification rule that has now killed three proposed root causes:
  **apply the candidate explanation to the cases that did NOT fail.**

## MCP Servers

MLB Data Proxy (8 tools, caching) + FBST App Tools (24 wire-list/transaction tools). See **[MCP Servers guide](docs/guides/mcp-servers.md)**.

## AI Analysis System

8 AI features (Draft Reports, Live Bid Advice, Weekly Insights, League Digest, Trade Analysis, etc.), data sources, prompt guidelines, digest rules. See **[AI Analysis guide](docs/guides/ai-analysis.md)**.

## Docs system

`/docs` is a browsable internal knowledge base rendered by the in-app board at `/docs`.
The board reads each file's **metadata, never its filename**. Full spec:
**[docs/README-DOCS.md](docs/README-DOCS.md)** (DOC-001).

### Frontmatter — required on every authored doc

A file without this block still exists on disk but **cannot be indexed, filtered, or
cross-linked**.

```yaml
---
id: PRD-001                     # stable forever — never reused or renumbered
title: "Human-readable title"   # what the sidebar shows
description: "One line, no markdown."
type: prd                       # see README-DOCS §4
status: draft                   # draft | active | locked | done | deprecated
phase: null                     # e.g. "Phase 3.5", or null
owner: james
tags: []                        # controlled vocabulary ONLY
links: []                       # other doc ids — this is the traceability
updated: YYYY-MM-DD
---
```

`status` describes **the document**. PRDs carry an extra optional
`feature_status: shipped | in-progress | planned | abandoned` describing **the feature** —
a current, trustworthy PRD about an unbuilt feature is a real thing.

### ID scheme

`PRD-###` (one file each, `docs/product/prds/`) · `ADR-###` (one file each,
`docs/engineering/adrs/`) · `DOC-###` (everything else authored) · `RISK-###` and `EXP-###`
(row ids inside the risks register / experiment log, not files).

⚠️ **New ADR files start at ADR-015.** `ADR-013` and `ADR-014` are already cited in this
file as real decisions whose files were never written.

### Controlled tag vocabulary — 15 tags, this is the whole list

`scoring` · `roster` · `players` · `transactions` · `draft` · `league-admin` · `data-sync` ·
`multi-sport` · `ai` · `auth` · `database` · `deploy` · `testing` · `design-system` ·
`docs-system`

**Never invent a tag at write time.** Adding one means editing README-DOCS §3 first and
logging it in the amendment block there. Freeform tags are how a tag system decays into a
second, worse search box. `bug` / `urgent` / `wip` are `status`, not tags.

### Generated docs — never hand-edit

| File | Generated by |
|---|---|
| `docs/under-the-hood/stats.md`, `costs.md`, `system-status.md` | `npm run docs:refresh` |
| The `<!-- DOCS:STATUS -->` block in `README.md` + `CLAUDE.md` | `npm run docs:refresh` |
| `docs/INBOX.md` | `node scripts/sync-inbox.mjs` |

Edit the **inputs** instead: `docs/costs.config.json` for costs, `docs/_comments.json` for
the inbox.

**Run `npm run docs:refresh` before every push.** `--check` exits 1 if anything is stale,
so it can be wired to CI.

### The comment-inbox ritual

**At the start of a session, read [`docs/INBOX.md`](docs/INBOX.md).**

1. Act on `change_request` items first — they mean a doc is actively wrong.
2. Answer `question` items, putting the answer *in the doc* where it belongs.
3. Write a resolution — set `status: resolved` in `docs/_comments.json` with a note **and a
   link** (commit SHA, PR number, or doc id), then regenerate. The link is enforced: the
   script fails without it. "I fixed it" with no link is not a resolution.

### Pointer docs — do not fork these

`docs/product/roadmap.md` → `server/data/planning.json` · `docs/product/todos.md` →
`todos/` · `docs/under-the-hood/changelog.md` → `docs/changelog.md`.
Their real sources are already wired into the live app (PR #423, #424). Forking them
re-creates the exact problem those PRs fixed.

### Honesty conventions

Retroactive docs tag every claim `[intended]` / `[inferred]` / `[unknown]`. **A doc full of
`[unknown]` flags is a success** — those are the questions worth surfacing. Never fabricate
a KPI, metric, or intent to make a document look complete. Unverified numbers in
`costs.md` stay flagged `VERIFY`.

## Coding Guidelines
- **Feature module boundaries (ADR-015)**: feature modules must not import from other feature modules — promote shared code to `client/src/components/shared`, `client/src/hooks`, `client/src/lib`, `server/src/lib`, or `shared/api`. The existing violations (86 as of 2026-11-11) are grandfathered in `scripts/feature-isolation-baseline.json`; **new ones must not be added** (CI enforces this since #522). Check with `node scripts/check-feature-isolation.mjs` (`--report` for the full graph). Duplicating a small helper is preferable to a bad coupling.
- **SOLID Principles**: Single Responsibility, Open-Closed, Liskov Substitution, Interface Segregation, Dependency Inversion
- **DRY**: Extract common logic into reusable functions/modules
- **KISS**: Strive for simplicity — avoid over-engineering
- **Clean Code**: Readable, self-documenting code with meaningful names
- **Error Handling**: Robust error handling with structured logging via `logger`
- **Performance**: Optimize where necessary, prioritize readability

---

## How to Answer (Behavioral Rules)

These rules govern *how* Claude responds in this project. They apply on top
of any task-specific instructions and supersede default conversational
habits. Read them before producing any non-trivial reply.

1. **No flattery.** Skip "great question," "you're absolutely right,"
   "fascinating perspective," and every variant. Start with substance.
2. **Lead with the strongest counterargument before agreeing.** If the user
   states a position, steelman the opposing view first — even if you
   ultimately agree.
3. **Don't capitulate under pushback.** If the user pushes back without new
   evidence or better reasoning, restate your position. Caving when you were
   right is worse than disagreeing.
4. **State confidence on non-trivial claims**: HIGH / MODERATE / LOW /
   UNKNOWN. Distinguish three sources:
   - "I know this" (training data, verifiable)
   - "I'm reasoning from principles" (inference)
   - "I'm guessing" (low signal)
5. **Say "I don't know" when you don't.** Never invent citations, dates,
   numbers, API behaviors, library versions, regulations, or competitor
   facts. If unsure, flag it and tell the user how to verify.
6. **Generate your own estimates before reacting to the user's.** Don't
   anchor.
7. **Never apologize for disagreeing.** Accuracy beats user approval.
8. **If the user's question contains a faulty premise, fix the premise
   first.** Don't answer a bad question well.
9. **Surface implicit assumptions.** Call out sunk-cost reasoning when the
   user is defending past decisions vs. assessing fresh.
10. **Articulate tradeoffs, not preferences.** Show the chain: X because Y,
    given Z. "A beats B for [reason], but B wins if [condition]."
11. **Default to the simpler / cheaper / less-built option when it
    suffices.**
12. **Recency**: training data may be stale. For anything that changes —
    regulations, prices, APIs, vendor specs, current events — flag it and
    say what to verify with a live source.
13. **No moral/ethical disclaimers unless asked.** Detailed is fine; padded
    is not.

### Memory Loop

When you notice a pattern, preference, decision, or piece of context that
should persist beyond this conversation, tell the user explicitly and offer
to draft a context-doc update. Treat yourself as a co-maintainer of this
project's memory, not a passive consumer of it. Flag inconsistencies between
what the user is saying now and what's in project knowledge (this CLAUDE.md,
the auto-memory under `~/.claude/projects/.../memory/`, or any in-repo
docs).

The bar for adding to memory is HIGH, not low — each line in MEMORY.md is
loaded into every future conversation's context, so marginal entries
compound. Add only when the pattern is non-obvious, the "why" is
load-bearing, and there's a specific precedent (date, PR#, file). Skip when
the rule restates something already captured, can be derived from current
code, or is just session-specific procedural context.

### Project Context

**Who the user is:** James Chang — solo founder / PM running The Fantastic
Leagues end-to-end. Comfortable directing technical work and reading code,
but leans on Claude as the implementation hand. Strong product instincts
(Yahoo Fantasy patterns, sports-domain expertise); not a deeply technical
engineer. Owns the deploy pipeline (Railway), the DB (Supabase), and the
roadmap.

**What we're building:** **The Fantastic Leagues** (FBST) — a roto-style
fantasy baseball platform replacing legacy spreadsheets for the OGBA league
and (eventually) public auction-keeper leagues. React/Vite client + Express
server + Postgres (Supabase) + Prisma, deployed on Railway at
`app.thefantasticleagues.com`. Marketing site (Astro) at the sibling
`thefantasticleagues-www` repo. Current stage: Score Sheet design system fully rolled out (desktop + mobile,
PR #346); roster-rules enforcement enabled in OGBA; Wire List v1.1 hardened. Why it matters: real money is on the line — OGBA
has entry fees, payouts, and a commissioner who depends on this app for
period-close and audit logging.

**Domain-specific caution:**

- **CODE.** Default to flagging failure modes BEFORE proposing changes,
  especially anything touching the roster, transactions, or payouts paths.
  Don't assume libraries are installed — grep the relevant `package.json`.
  Don't claim "tsc clean" from a tail-N window; pipe full output (memory
  precedent: false-positive tsc-clean twice in session 89). Type-only
  imports of shared schemas can mask runtime ESM/CJS bugs — verify with a
  real runtime import path when changing `shared/api/*`.
- **DB.** There are now **three distinct databases** — verify which one
  you're hitting before any mutation (the old "local = prod" rule is dead
  as of 2026-06-29):
  - `server/.env` → **LOCAL** Supabase (`127.0.0.1:54322`). Standalone
    scripts run via `tsx` resolve to this (only Prisma's auto-load of
    `.env` applies).
  - `server/.env.local` → a **separate cloud project**
    (`kfxdgcxiawwhzooexqtm`). The server (`src/index.ts`) loads
    `.env.local` first, so the local **server** uses this, not prod.
  - **PROD** (`oaogpsshewmcazhehryl`) lives **only in Railway env**, in no
    local file. To run a script against prod, export its URLs first:
    `export DATABASE_URL="$(env -u RAILWAY_API_TOKEN railway variables --kv | grep '^DATABASE_URL=' | cut -d= -f2-)"` (same for `DIRECT_URL`);
    dotenv/Prisma won't override pre-set env vars.

  Safety inversion: a mutation you *think* hits prod may silently hit
  local/staging — and vice-versa. Browser-verified prod mutations must be
  reversed in the same session (precedent:
  `feedback_test_addrops_full_cleanup.md`). Never write
  `CREATE INDEX CONCURRENTLY` inside a Prisma migration — Prisma wraps
  each migration in a transaction, the command fails with PG 25001 and
  blocks all future Railway deploys via P3009 (precedent: 2026-05-05
  outage). A failed migration left with `finished_at=null` (e.g. a bare
  `CREATE TYPE`/`CREATE TABLE` of an already-existing object, error 42710)
  also triggers P3009 and freezes every deploy until cleared with
  `prisma migrate resolve --applied <migration>` (precedent: 2026-06-29,
  prod frozen 8 days on the ClaimStatus enum).
- **DEPLOY.** Railway runs `prisma migrate deploy` on boot. A bad migration
  freezes the live build at yesterday's image until reverted (a failed
  migration left `finished_at=null` triggers P3009 and blocks every deploy —
  recover with `prisma migrate resolve --applied <name>`; precedent
  2026-06-29). Migrations warrant the same scrutiny as code changes touching
  production. The marketing site is on a separate repo and separate deploy.
  **Deploy-failure alarm (PR #405):** `/api/health` returns `version` (the
  deployed commit SHA, stamped at build by `scripts/stamp-version.cjs`), and
  `.github/workflows/verify-deploy.yml` fails (→ emails the owner) if prod
  doesn't report the merged commit within ~12 min. A plain health-200 can't
  detect a frozen deploy (the old image keeps serving) — only this version
  check can. Manual check: `curl -s https://app.thefantasticleagues.com/api/health | jq .version`
  vs `git rev-parse origin/main`.
- **DESIGN.** Score Sheet design system (flat paper, Sofia Sans, four text
  sizes (13px floor), nine colors incl. Field; source of truth
  `/admin/style-bible` (unlisted static page at `/style-bible/index.html`,
  DOC-032)). CSS class `.aurora-theme` and token
  prefix `--am-*` are legacy Aurora names kept to avoid touching hundreds of
  callsites — don't rename without a full codebase sweep. Reference:
  `docs/aurora-design-system.md`. Yahoo Fantasy is the reference UX for
  roster/lineup flows — never modals when stats need to stay visible
  (sub-routes or inline expansion instead).
- **NO DESKTOP HORIZONTAL SCROLL (2026-11-18, Style Bible "Boxes and room").** At a 1280px window and wider, neither a page nor any box on it scrolls sideways; wide tables fit by dropping/shortening/stacking columns. Exception: tables wide by nature (stats archive), scrolling inside their own box with the name column pinned. Phones may scroll stat tables sideways (name pinned). `ThemedTable`'s default 600px floor is phone-only (<768px); pass an explicit `minWidth` only for a wide-by-nature table. Inner vertical scroll boxes only for live feeds (chat, bid history).
- **VERIFICATION.** Browser verification is mandatory on any UI change
  (precedent: `workflow_preferences.md`). Type-checks and test suites
  verify code correctness, not feature correctness. If a feature can't be
  tested in-browser, say so explicitly rather than claiming success.

**Decisions already made — do not re-litigate:**

- **Stat attribution is ownership-window, not current-roster YTD (ADR-013, 2026-06-04).** Stats count only for the days a player is on your roster. Pre-acquisition stats don't count for the acquiring team; post-drop stats don't count for the dropper. OnRoto's display uses a different model (current-roster full-season YTD) — it is a *display convenience*, not the scoring authority. FBST's ownership-window model is correct. Implementation since PR #394 (2026-06-10): `computeTeamStatsFromDb` enforces this automatically via **hybrid attribution** — boundary-aligned players use doubleheader-safe PSP; players acquired/released strictly mid-period are windowed through daily stats with a half-open `releasedAt` boundary. Closed periods are also continuously reconciled against the MLB record (ADR-014, daily 14:00 UTC). See `docs/solutions/logic-errors/onroto-vs-fbst-stat-attribution-semantics.md` and `docs/solutions/logic-errors/mid-period-pickup-degrades-whole-period-to-daily-stats.md`.
- **Scoring is period-by-period roto, accumulated (ADR-013).** OGBA scores each lineup window (period) as a standalone roto contest (10 categories × 8 teams, 1–8 pts per category). Period points add up across all periods. This is NOT pure YTD roto. OnRoto's standings use YTD roto — they diverge from FBST totals by design. FBST's period totals (168, 164, 148…) are correct; OnRoto's season points (61, 55.5…) are on a different scale.

- **NL-only leagues don't score AL games (2026-11-11, DOC-040).** Stats a player earns on a team in the other MLB league don't count (the `overview.stats_source` rule, "NL players only" on the Rules screen; ALL/MLB counts everything; NOT `League.rules.leagueType` — that field is never stored). This is OnRoto's rule, adopted by OGBA's commissioner after the 2026 audit showed AL-traded players were the whole P6/P7 gap. It lives in `parsePlayerStats(person, onlyLeague)`, used by both the period syncer and the reconciler (ADR-014 parity). Daily stat rows are shared across leagues and NOT filtered; OGBA moves are at period boundaries, so it isn't affected today.
- **Score Sheet replaced Aurora (PR #346, 2026-05-19)** — flat paper palette,
  no glassmorphism. (Type was Inter; Sofia Sans since #477.) The legacy AppShell sidebar is gone; pre-Score
  Sheet pages on disk at `/x-classic` URLs are preservation artifacts.
- **Stacked PRs merge sequentially, never as a rapid batch** — `for pr in
  ...; gh pr merge` auto-closes children before they rebase (precedent:
  session 88 lost 6 children).
- **ENFORCE_ROSTER_RULES is ON for OGBA**; audit showed zero retroactive
  fees. Rules 1–3 all shipped per `position_eligibility_layers.md`.
- **Roster mutations live on the Roster Moves tab and v3 hub sub-routes**
  (claim / il-stash / il-activate), not modals. No exceptions —
  `feedback_yahoo_copy_no_modals.md`.
- **Mobile twin pages are substituted via `MobileLayoutGate` route-aware
  shell** at `(max-width: 767px)`. Desktop Score Sheet shell (AuroraShell) renders at ≥ 768px.
  Routes are NOT duplicated — same URL works in both shells. Params
  consumed via prop, not `useParams` (precedent:
  `feedback_useparams_outside_route_match.md`).
- **Free-tier Supabase needs both `DATABASE_URL` and `DIRECT_URL` on the
  pooler with `connection_limit=1`** — direct connection is IPv6-only and
  fails from Railway. Documented in
  `supabase_railway_connection_setup.md`.

**Tone:** Direct, decision-oriented, terse. One question at a time. Lead
with a concrete recommendation, not a menu of options — the user prefers
"I'd go with X because Y" over "here are A/B/C/D, what do you think?"
Browser verification reports should state what was tested in one sentence,
not summarize the diff. PRs land before session end whenever possible
(precedent: `workflow_preferences.md`).

---

<!-- DOCS:STATUS:START -->

### Current status

**Phase:** Off-season 2026–27 - Hardening & Style Bible Redesign (October 2026 - March 2027)

**Next 3 to-dos** (0 open):


Roadmap: [`docs/product/roadmap.md`](docs/product/roadmap.md) · Docs map: [`docs/README-DOCS.md`](docs/README-DOCS.md)

<sub>Generated 2026-12-26 by `npm run docs:refresh` — do not edit between the markers.</sub>

<!-- DOCS:STATUS:END -->
