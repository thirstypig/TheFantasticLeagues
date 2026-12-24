# STATUS

**Last updated:** 2026-12-24

## One-line description
The Fantastic Leagues (FBST): a web app for roto fantasy baseball leagues with auctions, keepers and a commissioner. It replaces spreadsheets and OnRoto for the OGBA league.

## Scope / positioning
- **For:** small private auction-keeper leagues. Today that is OGBA only (8 teams, NL-only, real money).
- **Not:** open signup yet, head-to-head or daily fantasy. NFL/NBA are admin-only test pages

## Stack & hosting
- **Frontend:** React 18, Vite 5, TypeScript, Tailwind 3, Sofia Sans
- **Backend:** Express 4, TypeScript (ESM), Prisma 6, Zod
- **DB / auth:** Supabase (Postgres and Auth). Email via Resend.
- **Hosting:** Railway, one service for API and client. Nixpacks build, `prisma migrate deploy` on boot.
- **CDN / DNS:** Cloudflare DNS only; marketing site is Astro on GitHub Pages

## URLs
- **Marketing:** https://www.thefantasticleagues.com
- **App:** https://app.thefantasticleagues.com (`/api/health` reports the deployed SHA)
- **Staging:** none hosted (a separate Supabase project used from a local server)

## Shipped (last 60 days)
- GA4 fixed: the app now reports page views, logins and events to the one property shared with www (G-5FS3SKCH55). Before, `ga.ts` replaced `window.gtag` with a shim that pushed plain arrays, which gtag.js ignores, so nothing after the first page reached GA and the second property (G-66ZM096S4D) got nothing. The automatic first page view is off so every page view goes through `trackPageview()` with invite tokens redacted. `VITE_GA_MEASUREMENT_ID` is no longer read.
- Google Analytics loads only on thefantasticleagues.com, www. and app. (one list in `client/src/lib/gaHosts.ts`, copied into `index.html` and pinned by a test). Local dev had sent 77 page views from `localhost` into the real GA property in one week
- Site admins can delete a league member's account from the admin Users page. It is refused while the person is in a league whose season isn't finished (the panel lists those leagues and teams so the commissioner can remove them or hand the team on) or runs unfinished Squares boards. Past teams keep their results as "Deleted player"; the sign-in is removed too. Today this blocks every OGBA member, since both OGBA leagues still have a 2026 season not marked finished
- Today for someone in no league says "You're not in a league yet / Find a league" again. The league picker lands them on the public OGBA league, whose standings need membership, so they saw "Standings are unavailable"; Today now checks their memberships and asks nothing of that league (admins unchanged)
- Phone standings for a pitching-only league no longer flash with no tab selected (this also turned main CI red at random)
- Creating a season by copying a league now requires being that league's commissioner
- Create league works again: the page called /api/leagues but the server answered at /api (404 for everyone), and a first league's invite-code screen was lost when the app switched to the new league
- xlsx 0.18.5 → 0.20.3 (from SheetJS, which no longer publishes to npm); Excel uploads and the archive parser now read file bytes themselves, since 0.20 cannot open a path on its own. Lint tooling minimatch patched. Left for their own PRs: react-router 7, Prisma 7
- Row-level security on for every database table; a test requires it for new tables
- League scoring settings and roster setup can be read only by league members (or an admin); removed an unused periods list route
- Access checks on four routes: team season stats (league members), public profile (sign-in; league history only to people who share a league), matchup scoring (commissioner), draft auto-pick (team owner or commissioner)
- Vite 5 → 6.4.6 (client + root) and MCP lockfile patches, clearing a critical dev-server advisory that turned the CI audit red
- Past seasons archive (#537–#562): 23 seasons, season pages, trophy case (fits a phone, #546), player check tab with a guide (#559, #560); original workbook download per season; admin sets who checks names; 5 seasons with a missing meeting roster say which one (#562)
- Dependency audit fixes in all 5 lockfiles; 0 critical (#565)
- NBA/NFL pages admin-only and marked as tests; admin page groups its hidden pages (#556)
- 2026 season closed and audited; standings match MLB in all 7 periods (#470–#535)
- Style Bible redesign, auction, live meeting with a clock (#473–#504)
- League-specific scoring categories (#513); period-close audit (#535)
- Hardening: roster version guard, IL and keeper fixes, coverage floor, real-Postgres standings tests (#500–#523)

## In progress
- Football Squares (/squares): PR 1 of 5 live (tables and board math). PR 2 live: the whole server (boards, invites, picks, lock, scores, money, game list). PR 3 live (#578): the first screens: your boards, new board (ESPN game list or enter one yourself), share link, invite page with email sign-in link, payment handles, and the board where you pick squares. Hidden: only admins and SQUARES_TESTERS emails until SQUARES_OPEN=true. Before launch, Supabase Redirect URLs must allow /squares/join/** or the sign-in email lands on the home page. PR 4a live (#579): an unsold Final is refunded, split by squares bought (on a full-board prize the unsold squares count as the commissioner's). PR 4b live (#580): lock sheet (share of sold or full-board prizes), results by quarter with winning squares ringed, score entry and correction for the commissioner, and a Money tab (who owes whom, I sent it / Got it / Undo, Venmo and PayPal links, Zelle handle, refund split). PR 5 live (#581): squares-only shell: someone signed in with no league, for whom Squares is open, gets just a Squares tab, / opens their boards, and league pages say Not available (account, help, league invites and create-league stay open); while Squares is hidden from them they keep the usual no-league screens. The league-data leaks the plan listed for PR 5 were already closed in #569–#571. Commissioners can cancel an open or locked board (Cancel this board, with a confirm). League members reach it from "Football Squares" in the account menu (desktop and phone), shown only when the server lets them into Squares. Next: a prod dry run with one tester (redirect URL, sign-in email delivery), then launch (SQUARES_OPEN)
- Account deletion (live, #582): Profile has "Delete my account" for people in no fantasy league. It anonymizes rather than deletes the row (email becomes deleted-<id>@deleted.invalid, name "Deleted player", photo, payment handles, sign-in links, profile, sessions, push subscriptions, pending league invites and marketing-list rows for the address cleared), writes UserDeletionLog, then deletes the Supabase sign-in user and removes any account a request in flight re-created under the old email. Squares claims and payments stay, so other people's boards don't change. Blocked for admins, anyone in a league (an admin handles those), and a commissioner with an open or locked board. On the Money tab a deleted payee reads "This player deleted their account, so their payment info is gone. Settle this one outside the app." instead of asking you to contact them
- Past seasons archive (2003–2025): data cleanup. 8,098 roster names in the player check, 244 still need a person to decide (the commissioner now has All teams access). Re-scoring is on hold until the rosters are complete

## Open bugs / known issues
- OGBA's 2026 seasons are still marked in season, which blocks the admin account delete (#586) for every OGBA member. League 20 (the real 2026 league) has all periods completed: end it in Commissioner → Season. League 1 has a leftover 2026 season that never ran (its Period 1 still "active", so the nightly sync keeps writing stats for it): remove it with `server/src/scripts/remove-leftover-season.ts` (dry run first, then --apply)
- 2026 P4/P7 ±1 differences from OnRoto are OnRoto errors (FBST = MLB = Baseball-Reference)
- One mobile standings test flaked once in CI (passes locally)
- Audit advisories still needing major upgrades: react-router 7 (high; open redirect via user-supplied paths, and no code navigates to one), prisma 8 (high, CLI only), mermaid 13 (katex, low), csv-parse 7. Patch-level fixes for es-toolkit, parse5, minimatch, vitest 4.1.12 and qs (express 4.22.3) applied 2026-12-24; xlsx fixed in #572

## Next phases (in order)
- Football Squares (/squares): built and live but hidden (#573–#583); next a prod dry run with one tester (Supabase redirect URL, sign-in email reaching a non-team address), then SQUARES_OPEN=true; target before the Super Bowl (Feb 14, 2027)
1. Finish the archive: player check, player stats, re-score past seasons
2. Public auction-keeper leagues (not scheduled)

## Decisions changed recently
- 2026-12-24: One GA4 property for www and the app (G-5FS3SKCH55); G-66ZM096S4D retired. Why: one property follows a visitor from the marketing site to signup, and the second one was receiving nothing.
- 2026-12-22: Account deletion anonymizes in place (Squares rows point at the user with ON DELETE RESTRICT, and deleting them would change other people's winners and money); self-serve only for people in no league; blocked while a commissioner has an unfinished board
- 2026-12-22: Squares-only shell turns on only when Squares is open to that person (the server answers), not for every no-league user, so a stranger never lands on a Not available page before launch
- 2026-12-21: Football Squares, unsold Final: the leftover prize is refunded, split by squares bought (built in PR 4a)
- 2026-12-21: Football Squares legal question cleared by James; build started. The app records who owes whom and never moves money
- 2026-11-24: Archive seasons read from the season's own workbook; the next year's "End of Season" copy can include offseason trades. Commissioner decisions on the player check are final, like the admin's; other owners can decide only their own team
- 2026-11-19: 2026 P4/P7 ±1 differences from OnRoto are OnRoto errors (todo #331)
- 2026-11-18: No sideways scrolling on a computer (1280px and wider); phones may scroll stat tables with the name pinned (Style Bible)
- 2026-11-11: AL games don't count in NL-only leagues (OnRoto's rule)
