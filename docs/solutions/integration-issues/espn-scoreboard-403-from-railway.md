---
title: "ESPN's scoreboard refuses our Railway server (403), so the Squares game list was empty in prod"
slug: espn-scoreboard-403-from-railway
category: integration-issues
severity: medium
date: 2026-12-26
tags:
  - squares
  - third-party-api
  - csp
  - deploy
affected_files:
  - shared/api/espnScoreboard.ts
  - server/src/features/squares/lib/espnGames.ts
  - client/src/features/squares/api.ts
  - server/src/index.ts
symptoms:
  - "Squares → New board: \"The game list isn't loading right now\" for every date, NFL and college"
  - "Prod log: `squares: ESPN game list unavailable` with `ESPN scoreboard answered 403`"
  - Works locally, and every test passes
---

# ESPN's scoreboard refuses our Railway server (403)

## What happened

The "Pick a game" step lists games from ESPN's public scoreboard
(`site.api.espn.com/apis/site/v2/sports/football/{nfl|college-football}/scoreboard?dates=YYYYMMDD`).
At first the server fetched it. In prod, every request came back **403**, so the route returned
`{ games: [], unavailable: true }` and the page fell back to "enter a game yourself". The feature
never worked in prod, from launch (#577) until #592.

Nothing local could show it:
- From a laptop the same URL returns 200 with any User-Agent (`node`, empty, `undici`,
  `Mozilla/5.0`) and with Node's own `fetch`.
- Unit tests inject a fake fetcher.
- Browser checks ran against a local server, which runs on a laptop and isn't blocked.

So the block depends on **where the request comes from**, not on how it's shaped. It is most
likely ESPN refusing cloud/datacenter IP ranges [Likely, not confirmed with ESPN].

## How it was found

Read the prod log before guessing:

```
env -u RAILWAY_API_TOKEN railway logs --deployment | grep -i espn
```

Then rule out the request format by retrying from a laptop with several User-Agents. Every one
returned 200, which leaves the host as the cause.

## Fix (#592)

- The **browser** fetches ESPN directly. The feed sends `access-control-allow-origin: *`, so
  this works from the page. It uses plain `fetch` with `credentials: "omit"` and no headers.
  Don't use `fetchJsonApi` for it: that would send the user's sign-in token to ESPN.
- On any failure (refusal, network error, odd response), the page falls back to our
  `/api/squares/games` route, which still exists.
- The parser moved to `shared/api/espnScoreboard.ts`, so client and server share one copy.
- **CSP:** `connect-src` gained `https://site.api.espn.com`. `img-src` gained
  `https://a.espncdn.com`: team logos had **also** been blocked in prod, a second fault the
  first one was hiding.

Trust is unchanged: board creation still checks the chosen game server-side (including the
logo host), and scores are still entered by the commissioner.

## Lessons

1. **A third-party feed that works locally can still be blocked from the host.** For anything
   the server fetches from outside, the real check is a prod log line or a prod request, not a
   local run.
2. **When an outside call fails, check the CSP too.** A browser-side fetch or image from a new
   host needs `connect-src` / `img-src`. Test against the **production build served by
   Express** (`npm run build` in client/, then the server): the Vite dev server doesn't apply
   helmet's CSP, so a dev-server check passes even when the policy would block it.
3. **One fault can hide another.** Logos never got the chance to fail while the list was empty.
