# Agent Workflows

Deterministic workflows for assistants working in this repository.

## Bootstrap Loop

1. Read `CLAUDE.md` and `.agents/CLAUDE.md`.
2. Run `yarn harness:context`.
3. Run `yarn worktree:env` to identify the deterministic app URL for the current worktree.
4. Confirm current branch and uncommitted diff before editing.

## Change Loop

1. Make the smallest complete change.
2. Run `yarn harness:verify`.
3. Use Conventional Commit message format: `type(scope): subject` (or `type: subject`).
4. If a command fails, fix and re-run until all gates pass.

## Required Gates

- `yarn typecheck`
- `yarn test`
- `yarn lint`
- `yarn test:e2e:if-available`

`yarn harness:verify` runs the same gates in order and includes a docs-map check.

## Playwright Conditions

- Playwright runs only in cloud/CI or when `PLAYWRIGHT_FORCE=1`.
- A database connection must be configured and reachable.
- If the guarded e2e command skips, include the skip reason in status updates and final output.
- Running all Tasks specs (`tests/e2e/tasks*.spec.ts`) with the default worker count needs the production build,
  as CI uses: `yarn build && yarn preview --host localhost --port 4173`, then run Playwright with
  `PLAYWRIGHT_BASE_URL=http://localhost:4173`. Against `yarn dev` (Playwright's local default) use `--workers=2`:
  the dev server serves each page as hundreds of unbundled modules and stalls when every spec file loads pages at
  once. The Tasks specs make their own users and workspaces, so on an unseeded database run them directly with
  `E2E_REQUIRE_SEED=0 yarn test:e2e tests/e2e/tasks*.spec.ts`, plus `--workers=2` against `yarn dev` or the base URL
  above against the build (Playwright's preflight otherwise requires the seeded user; `yarn test:e2e:if-available`
  always does). Local Playwright output goes to the OS temp
  folder (`veerify-e2e/<worktree>-<path hash>/test-results`), outside the dev server's file watcher.
- Every spec signs in from 127.0.0.1, and Better-Auth's own limiter allows 3 sign-ins per 10 s per client IP. The
  server Playwright starts (and the CI E2E job) sets `E2E_DISABLE_AUTH_RATE_LIMIT=1`, which turns Better-Auth's limiter
  off (`lib/e2e-auth-rate-limit.ts`; the server logs a warning when it is active). It is compiled in only when the server is
  built with `E2E_AUTH_RATE_LIMIT_BYPASS_BUILD=1` (deployed builds never pass it), and at runtime it is honoured only when
  `BETTER_AUTH_URL` is plain http on localhost, 127.0.0.1 or ::1 and, on a production build (`yarn preview`), `CI` is
  `1` or `true` as well, and `APP_DOMAIN` is unset or a loopback host; otherwise it is ignored. Even then only requests
  sent straight to a loopback address skip the limit. The app's own limiter (`server/utils/rate-limit.ts`) is unchanged.
  When you build and start the preview server yourself (`PLAYWRIGHT_BASE_URL`), build with
  `E2E_AUTH_RATE_LIMIT_BYPASS_BUILD=1` and run with `E2E_DISABLE_AUTH_RATE_LIMIT=1 CI=1`, or specs after the third sign-in fail with "Sign-in failed: Too many requests". Never set it on a deployed
  server.

## UI Change Policy

- Update or add Playwright coverage for any user-facing behavior change.
- Re-run Playwright until updated workflow tests pass.

## Chrome MCP Loop

1. Ensure MCP is configured: `yarn codex:mcp:chrome:setup`.
2. Start app for the current worktree: `yarn dev:worktree`.
3. Use Chrome MCP for navigation, DOM snapshots, and screenshots.
4. Apply fix, then re-run the same browser path until behavior is clean.
