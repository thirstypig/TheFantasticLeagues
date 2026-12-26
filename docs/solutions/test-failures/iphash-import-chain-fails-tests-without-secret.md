---
title: "Importing anything that reaches ipHash fails CI tests that have no IP_HASH_SECRET"
slug: iphash-import-chain-fails-tests-without-secret
category: test-failures
severity: medium
date: 2026-12-23
tags:
  - testing
  - ci
  - imports
affected_files:
  - server/src/lib/ipHash.ts
  - server/src/lib/userDeletion.ts
  - server/src/lib/deletedUser.ts
  - server/src/features/admin/__tests__/adminErrors.test.ts
  - server/src/features/admin/__tests__/adminStats.test.ts
  - server/src/features/admin/__tests__/routes.test.ts
symptoms:
  - "CI: whole test files fail with 0 tests and `IP_HASH_SECRET env var missing or <32 chars`"
  - The same files pass locally
---

## What happens

`server/src/lib/ipHash.ts` throws **when it is imported** if `IP_HASH_SECRET` is
missing or short. That is deliberate: a misconfigured deploy must never hash with
an empty key. But every module that imports it, directly or through a chain,
inherits that check. `userDeletion.ts` imports `hashEmail` from it, so anything
that imports `userDeletion.ts` refuses to load without the secret.

CI's server test job doesn't set `IP_HASH_SECRET`. A test file that never
mentions ipHash still fails at load time if what it imports reaches ipHash.

It happened twice in one week:

- **#583:** `features/squares/service.ts` imported a small helper from
  `userDeletion.ts`, and every squares test failed in CI. Fix: the helpers moved
  to `lib/deletedUser.ts`, which imports nothing. **Keep it import-free.**
- **#586:** `features/admin/routes.ts` started mounting `routes/users.ts`, which
  imports `userDeletion.ts`. Three existing admin test files failed in CI. Fix:
  each sets the secret before any import runs (the same pattern as
  `features/sessions/__tests__/routes.test.ts`):

  ```ts
  vi.hoisted(() => {
    process.env.IP_HASH_SECRET ||= "test-ip-hash-secret-at-least-32-characters-long";
  });
  ```

## Why it passed locally

`env -u IP_HASH_SECRET npx vitest run` does **not** reproduce CI: a local env
file gets loaded during the run and puts the secret back. To reproduce, set it to
an empty string instead: `IP_HASH_SECRET= npx vitest run`. dotenv never
overrides a variable that's already set, even to an empty value. Use `||=` in
the hoisted line, because `??=` leaves an empty string alone.

## How to avoid it

- Before importing `lib/userDeletion.ts` (or anything else that reaches
  `ipHash.ts`) from a new place, ask whether a small import-free helper module
  would do.
- After adding such an import, run the affected test files with
  `IP_HASH_SECRET=` (empty) before pushing.
- Don't weaken the fail-fast check in `ipHash.ts` to make tests pass. It is the
  safety net for prod.
