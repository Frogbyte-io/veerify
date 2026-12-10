# Stage 06 — GitHub App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Veerify GitHub App instead of the per-project OAuth integration: a workspace admin installs it, project
admins connect repositories to projects (with label routing), and "Sign in with GitHub" moves onto the App's OAuth
client with encrypted tokens. Stage 07 builds the issue and comment sync on top of this.

**Architecture:** Stage 06 is over the ~3000-line budget for one PR, so it ships as three stacked PRs split by
feature:

- **06A — App foundation and installations** (`agent/TASKS-06-github-app`, this PR, stacked on 05B):
  - App config from env, the App JWT and installation tokens (no new dependency: `node:crypto` and `fetch`);
  - `github_installation` and `github_webhook_delivery`;
  - the verified install flow (Setup URL → OAuth round trip → ownership check) and unlinking;
  - the App webhook route: signature check, idempotency by delivery id, installation lifecycle events;
  - a GitHub tab in Workspace settings (installations, Connect, Disconnect; workspace admins), a one-line GitHub
    status in Tasks settings linking to it, `docs/github-app.md`,
    `.env.example`.
- **06B — repo connections and routing** (`agent/TASKS-06B-repo-connections`, stacked on 06A):
  - `github_repo_connection`, listing an installation's repositories with its token, connect / edit / disconnect
    per project, the default-per-repo rule;
  - `routeIssue()` (label filter, default, Tasks on) and the DB resolver Stage 07 calls;
  - `installation_repositories` events mark connections whose repo was removed;
  - the repositories section of the GitHub card.
- **06C — login on the App** (`agent/TASKS-06C-github-login`, stacked on 06B):
  - "Sign in with GitHub" on the App's client (`GITHUB_APP_CLIENT_*`), better-auth OAuth token encryption and a
    backfill that encrypts existing plaintext tokens;
  - Connect / Disconnect GitHub in Settings, `user.githubId` / `githubLogin` filled in, the
    `github_app_authorization` revoke event;
  - the old feedback GitHub integration (`github_integration`, `GITHUB_CLIENT_*`) stays (user decision); Stage 07
    ports issue creation from feedback onto the App and then removes it.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, better-auth 1.5, vitest (unit +
`tests/integration` with a mocked `fetch`), Playwright, Options API pages and components.

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Data model → GitHub; GitHub sync → Setup, Identity,
Configuration and hosting; Decisions). Base: the stage 01–05 plans.

## Decisions (builder's call, recorded here)

- **Env (all six, or GitHub is off):** `GITHUB_APP_ID` (numeric), `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`,
  `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` (the PEM; `\n` escapes or base64 of the file are accepted),
  `GITHUB_APP_WEBHOOK_SECRET`. A partial set logs one warning and counts as not configured: every GitHub route
  answers 503 `GITHUB_NOT_CONFIGURED` (the workspace and project reads, install, disconnect, the Setup URL, the OAuth
  callback, the confirmation routes and the webhook; nothing redirects or unlinks), and Workspace settings → GitHub and
  the Tasks settings status line render "not set up on this server" from that answer. Optional `GITHUB_API_URL` / `GITHUB_WEB_URL` (defaults `https://api.github.com`,
  `https://github.com`) exist only for tests and GitHub Enterprise; nothing else reads them.
- **No new dependency.** The App JWT is RS256 signed with `node:crypto` (`iat` 60 s in the past, `exp` 9 minutes
  ahead, `iss` the App ID). GitHub HTTP goes through one `githubRequest()` (`fetch`, `Accept:
application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, a 15 s timeout). Tests stub `fetch`.
- **Installation tokens are scoped to the installation and minted only from our own rows.** `installationToken(config,
rowId, { repositoryIds? })` (`tokens.ts`) takes the Veerify id of a `github_installation` row, reads the row itself
  (gone or suspended → refused) and asks GitHub for a token for that row's installation, narrowed to the given
  repositories when passed. After minting it reads the row again and drops the token if the installation was
  disconnected or suspended meanwhile. Tokens are cached in process memory per row + repository set until 5 minutes
  before they expire, never written to the database or logs, and dropped when the installation is unlinked, deleted
  or suspended.
- **Tables (new `server/database/schema/github.ts`):**
  - `github_installation`: `id`, `organization_id` (workspace, cascade), `installation_id` (bigint, **unique**: one
    installation belongs to one workspace), `account_id`, `account_login`, `account_type` (`User` /
    `Organization`), `repository_selection` (`all` / `selected`), `suspended_at`, `linked_by_user_id` (set null),
    timestamps.
  - `github_webhook_delivery`: `delivery_id` (primary key, GitHub's `X-GitHub-Delivery`), `event`, `action`,
    `installation_id`, `processed_at`. 06 stores only the events it handles; Stage 07 adds issue
    events and a pruning job.
  - `github_installation_state` (migration `0089`): `installation_id` (primary key), `deleted_at`, `suspended_at`,
    `updated_at`: the last lifecycle state an `installation` webhook (deleted / suspend / unsuspend) reported, also
    for installations no workspace has linked yet. The link transaction inserts-or-locks it: deleted → refused
    (`removed`); a suspend or unsuspend reported after the flow read GitHub wins over that read. A webhook that comes
    while a link is being written waits on the same row and then applies to the linked row.
  - The old `github_integration` / `github_issue_link` stay through 06C (user decision); Stage 07 removes them once
    issue creation from feedback runs on the App (the new `github_issue_link` shape is Stage 07's).
- **Install flow (interactive session, workspace owner/admin only):**
  1. `POST /api/workspace/github/install` takes the `organizationId` the page shows (never the session's active
     workspace, which another tab can switch), checks the caller administers that workspace, binds it into the state,
     sets a short-lived signed cookie (`veerify_github_install`: user, workspace, nonce, 15 minutes,
     httpOnly, SameSite=Lax) and returns `https://github.com/apps/<slug>/installations/new?state=<nonce>`.
  2. GitHub sends the browser to the **Setup URL** `GET /api/github/app/setup?installation_id&setup_action&state`.
     The handler requires the same signed-in user as the cookie and keeps the installation id **only as a
     candidate** in the cookie. With a `state` equal to the nonce it redirects to GitHub's OAuth authorize page
     (`redirect_uri` = `/api/github/app/authorize`, `state` = the nonce); a wrong `state` ends the flow. **Without
     `state`** (GitHub's redirect after saving an existing installation, or a cross-site navigation swapping in a
     candidate) nothing continues by itself, and nothing about the candidate's GitHub account is revealed before
     GitHub has verified the user: the browser goes to `/workspace/github-confirm`, whose first step shows **only
     the target workspace**; Continue (a same-origin `POST /api/github/app/confirm`, `requireSameOrigin`, browser
     session) starts the OAuth check, which verifies with the S1 rules but does **not** link; the browser comes back
     to the page, whose final step shows the verified account, and only Connect (the same POST) links it. The
     callback refuses an unconfirmed candidate, and the pending endpoint never returns account details for an
     unverified one. Each confirm POST carries the `flowId` the page showed (a new one for every candidate and
     step), so a candidate another tab swapped in is never confirmed (409, and the flow's cookie is left as it is, so a stale
     tab never ends a newer flow); Continue also rotates the nonce, so the OAuth
     `state` belongs to the confirmed candidate only.
  3. `GET /api/github/app/authorize?code&state` requires `state` to equal the cookie's nonce (strict) and the same
     user, exchanges the code for a user-to-server token, and links the installation only if
     **`GET /user/installations` lists it** (the user can administer that installation on GitHub) and
     **`GET /app/installations/{id}` with the App JWT** confirms it belongs to this App, and the user
     **administers the installation's account**: for a personal account `GET /user` is that account, for an
     organization `GET /user/memberships/orgs/{org}` is `state: active`, `role: admin` (`/user/installations` alone
     also lists installations of collaborators and ordinary members). The account and
     repository selection come from GitHub's answer, never from query parameters. The user token is used only for
     this check, revoked right after (best effort) and never stored. The cookie is cleared on every outcome.
  4. The caller is re-checked as a workspace admin in step 3 (roles can change in 15 minutes), and again in the
     transaction that writes the link, with the `member` row locked (`for update`), so a demotion during the GitHub
     calls never links. The browser returns
     to `/workspace?tab=github&github=<outcome>` (`connected`, `denied`, `taken`, `expired`, `failed`); the page shows a
     toast and removes the parameter.
  - An installation already linked to another workspace is refused (`taken`); linking it again to the same
    workspace updates its account details. Installing from GitHub without starting in Veerify does nothing until an
    admin presses Connect in Veerify (GitHub then shows the existing installation; saving returns to the Setup URL).
- **Disconnect** (`DELETE …/github/installations/{installationId}`, workspace owner/admin, interactive session)
  removes the row (06B: its connections go with it) and the cached tokens. It does **not** uninstall the App on
  GitHub; the card links to the installation's GitHub settings page for that.
- **Who sees what (decided 2026-12-07):** Workspace settings → GitHub is a tab for workspace owners and admins only
  (`/api/workspace/github`, 403 for members); there they see the installations, Connect and Disconnect. API keys can
  read; installing and disconnecting need a browser session (`requireInteractiveSession`). Tasks settings shows
  every project member one line (`/api/tasks/projects/{projectId}/github`): the connected account logins, or that
  GitHub is not set up, with a link to Workspace settings → GitHub.
- **Webhook route `POST /api/github/app/webhook`** (public, signature is the authentication):
  - 503 when not configured; body capped at 25 MiB (GitHub's limit, 413 above it); the raw body is checked
    against `X-Hub-Signature-256` with HMAC-SHA256 and `timingSafeEqual` before it is parsed (401 otherwise);
    `X-GitHub-Delivery` and `X-GitHub-Event` are required (400).
  - Handled in 06A: `ping`; `installation` (`deleted` removes the row, `suspend` / `unsuspend` set or clear
    `suspended_at`, every action refreshes account login and repository selection of a linked row);
    `installation_repositories` (refreshes repository selection; 06B also marks connections). `installation.created`
    links nothing: only the verified flow links an installation to a workspace. For installations no workspace
    has linked, `deleted` / `suspend` / `unsuspend` are only recorded in `github_installation_state` (so a link in
    progress can refuse or adopt them); other events for them are acknowledged and ignored.
  - **Idempotency:** one transaction inserts the delivery row (`on conflict do nothing`; a
    concurrent copy waits on the key and then finds it) and applies the event. A delivery already processed answers 200 `{ duplicate: true }`; a
    failure rolls everything back and answers 500, so a GitHub redelivery (same delivery id) is processed again.
  - Every other event (issues, comments) answers 202 `{ ignored: true }` without storing anything until Stage 07.
- **Routes:** `/api/workspace/github` (+ `/install`, `/installations/{id}`) take the workspace the page shows
  (`organizationId`, never the session's active workspace) and check the caller administers it; disconnect only
  removes a row of that workspace;
  `/api/tasks/projects/{projectId}/github` reads the project's workspace status; the three App endpoints under
  `/api/github/app/…` are called or redirected to by GitHub.
- **Repo connections (06B):** `github_repo_connection` (`id`, `project_id`, `installation_row_id`, `repo_id`,
  `repo_full_name`, `label_filter`, `is_default`, `access_lost_at`, timestamps (no `position` or `auto_import`: see
  the 06B decisions below); unique `(project_id, repo_id)`; partial unique `(repo_id) where is_default`).
  - The client sends a repository id only; the server finds it among the repositories of an installation linked to
    the **project's** workspace, listed with that installation's token (`GET /installation/repositories`, paged). A
    repository GitHub does not list is 404. One App installation per GitHub account and one workspace per
    installation means a repository can only ever be connected inside one workspace.
  - The first connection of a repository becomes its default; making another one default moves the flag in one
    transaction; disconnecting the default passes it to the oldest remaining connection with access (else the
    oldest one). Defaults are per repository
    of an installation: after a transfer to another GitHub account the repository id comes through another
    installation, whose connections and default never touch the old ones; routing uses the delivering installation's.
  - Label filters match one label name, case-insensitively, trimmed.
  - `routeIssue(connections, labels)`: label-filter matches in connection order (`created_at`, then `id`), the
    first wins and the rest are returned for logging; otherwise the default; otherwise nobody. Connections of
    projects with Tasks off, or whose repo access was lost, are skipped.
  - A repository removed from the installation marks its connections `access_lost_at` (shown as a warning);
    adding it back clears it.
- **Login on the App (06C), and why existing GitHub users are not locked out:**
  - `socialProviders.github` uses `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET`. Login today runs on the old
    OAuth app (`GITHUB_CLIENT_*`, `lib/auth.ts`), so GitHub users exist. better-auth finds their `account` row by
    `providerId = 'github'` and `accountId` = the numeric GitHub user id, which is the same id whichever client
    signs them in. So the same user signs in; GitHub shows a consent screen once, and better-auth replaces the
    stored token with the App's user-to-server token on that sign-in.
  - The App needs the **Email addresses (read)** account permission, so better-auth can still read the primary
    email for new sign-ups (`/user/emails`).
  - If a deployment ships 06C without the App env, the GitHub button is shown **disabled** with the note "GitHub
    sign-in isn't available on this server" (`runtimeConfig.public.githubLogin`, decided 2026-12-07), and GitHub
    users sign in with a magic link or password reset on the same email; no account is lost. The deploy
    note in `docs/github-app.md` says to set the App env first.
  - `account.encryptOAuthTokens: true`; better-auth still reads plaintext rows, and an idempotent backfill at
    server start encrypts existing access, refresh and id tokens in place (details in the 06C decisions).
  - The `github_app_authorization` `revoked` event deletes the stored tokens of that GitHub user (they stay able to
    sign in; Stage 07 falls back to the installation token).
  - Old OAuth-app tokens are not migrated: they belong to another client and are replaced on next sign-in.
- **Old integration (feedback → GitHub issues):** kept by 06C (user decision); Stage 07 ports it onto the App and
  then removes it (see Stage 07 below).

## Decisions on the open questions (2026-12-07)

1. **Where installations are managed — decided 2026-12-07:** Workspace settings → GitHub, one section for the
   workspace, workspace admins only. Project Tasks settings shows a one-line status linking there.
2. **Disconnect does not uninstall the App on GitHub — decided:** Veerify only forgets the installation; the card
   links to GitHub to uninstall.
3. **One workspace per installation** (builder's pick, not questioned): an installation linked to one workspace
   cannot be linked to a second; the second admin is told it is in use.
4. **An issue with no label match and no default goes nowhere — decided** (06B, used by 07): nothing is created;
   the pick-and-import page (07) still lists it. The first connection of a repository is its default automatically, so
   this only happens after the default is removed with no other connection left.
5. **GitHub login without the App (06C) — decided:** the button stays on login and signup but is disabled, with
   the note "GitHub sign-in isn't available on this server".

## Known limitations

- **GitHub admin rights between Verify and the final Connect (review S13, accepted as a limitation).** On the
  confirmation path, GitHub verifies once (OAuth check) that the user administers the installation's account; the
  final Connect then re-reads the installation with the App JWT (same account) and re-checks the Veerify workspace
  admin under a lock, but not the user's GitHub organization role, because the user token is revoked right after the
  check. Someone whose org admin role is removed on GitHub in the minutes between Verify and Connect can still finish
  linking. The window is bounded by the 15-minute install cookie, and the user had admin rights at Verify.

## Setup the user must do

Nothing here is created by the code. Do this once per environment (production, staging, and a separate App for local
development if you want to try it locally). Never commit any of these values.

1. **Create the App:** GitHub → Settings → Developer settings → GitHub Apps → New GitHub App (for the Frogbyte org:
   Organization settings → Developer settings → GitHub Apps).
   - **Name:** `Veerify` (production), `Veerify Staging`, `Veerify Dev (<you>)`. The slug GitHub derives from it is
     `GITHUB_APP_SLUG`.
   - **Homepage URL:** `https://app.veerify.io`.
   - **Callback URLs** (both):
     - `https://app.veerify.io/api/auth/callback/github` (sign in, used from 06C);
     - `https://app.veerify.io/api/github/app/authorize` (installation check, 06A).
   - **Expire user authorization tokens:** on.
   - **Request user authorization (OAuth) during installation:** **off** (Veerify uses the Setup URL instead).
   - **Enable Device Flow:** off.
   - **Setup URL:** `https://app.veerify.io/api/github/app/setup`, with **Redirect on update** on.
   - **Webhook:** Active; **Webhook URL** `https://app.veerify.io/api/github/app/webhook`; **Webhook secret**: a
     random value, for example `openssl rand -hex 32`.
   - **Repository permissions:** Issues **Read and write**; Metadata **Read-only** (required). Nothing else.
   - **Organization permissions:** Members **Read-only** (to check the installing user is an organization admin).
   - **Account permissions:** Email addresses **Read-only**.
   - **Subscribe to events:** Issues, Issue comment. (Installation, installation repositories and authorization
     revoked events are sent to every App without a checkbox.)
   - **Where can this GitHub App be installed:** Any account (production; customers install it). A dev App can be
     "Only on this account".
2. **After creating it:** note the **App ID** and **Client ID**; **Generate a new client secret**; **Generate a
   private key** (downloads a `.pem`).
3. **Set the env** (deployment secrets, or `.env` locally):
   - `GITHUB_APP_ID` — App ID;
   - `GITHUB_APP_SLUG` — the slug from the App's public URL `github.com/apps/<slug>`;
   - `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`;
   - `GITHUB_APP_PRIVATE_KEY` — the `.pem` content with newlines written as `\n`, or `base64 -w0 key.pem`;
   - `GITHUB_APP_WEBHOOK_SECRET` — the webhook secret from step 1.
4. **When 06C deploys:** keep `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` and the old OAuth app: only sign-in moves
   to the App; the feedback GitHub integration keeps using the old app until Stage 07 retires it.
5. **Local development:** a dev App with `http://localhost:3000/...` callback and setup URLs, and a tunnel for the
   webhook (for example `smee.io` or Tailscale Funnel) pointing at `/api/github/app/webhook`.

## Global Constraints

- `createError()` for every server error with `data: createErrorResponse(code, msg)`; new code
  `GITHUB_NOT_CONFIGURED` in `ErrorCode` (06B adds `GITHUB_UNAVAILABLE`, 502, for GitHub outages); success via `createSuccessResponse(data)`.
- Every route file has an `@openapi` block (tags `[Tasks]` for project routes, `[GitHub]` for the App endpoints),
  then `yarn openapi:generate`; `yarn openapi:check` passes.
- Schema changes only via `yarn db:generate` (06A: `0088`, `0089`), then `yarn db:migrate`. Never hand-edit SQL.
- No GitHub token, key, secret or code in logs, errors, responses or the database (except better-auth's encrypted
  account tokens in 06C).
- Options API only, `<Skeleton>` while loading, `components/ui` untouched, every UI workflow in Playwright.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A workspace can only link an installation its admin can administer on GitHub: the installation id from the Setup
   URL is a candidate only, `state` is bound to a signed cookie and the same user, and `/user/installations` plus
   the App JWT confirm it → integration tests in 06A Task 3.
2. Webhook deliveries are authenticated before parsing (constant-time) and processed once; a failed delivery can be
   redelivered → unit tests and integration tests in 06A Task 4.
3. Installation tokens are only minted from server-side rows, scoped to one installation (and repositories when
   given) and never persisted → unit tests in 06A Task 2.
4. (06B) A repository can only be connected when an installation of the project's own workspace lists it; exactly
   one default per repository of an installation survives concurrent edits.
5. (06C) Existing GitHub users sign in to the same Veerify user; no plaintext OAuth token remains after the backfill.

---

# Part 06A — App foundation and installations (this PR)

### Task 1: Config, schema and errors

**Files:** `server/services/github/config.ts`, `server/database/schema/github.ts` (+ `index.ts`; migrations `0088`, and `0089` for `github_installation_state`),
`server/utils/response.ts` (`GITHUB_NOT_CONFIGURED`), `.env.example`;
test `tests/github-app-config.test.ts`.

- [ ] Tests: all six → config with the parsed key (both `\n`-escaped PEM and base64); one missing → `null`;
      non-numeric App ID → `null`; `requireGithubApp()` throws 503.
- [ ] Implement; `yarn db:generate`; commit `feat(github): App config from env and installation tables`.

### Task 2: JWT, HTTP client and installation tokens

**Files:** `server/services/github/http.ts` (`githubRequest`, `GithubApiError`), `server/services/github/app.ts`
(`createAppJwt`, `getAppInstallation`), `server/services/github/tokens.ts` (`installationToken`,
`forgetInstallationTokens`); tests `tests/github-app-client.test.ts`, `tests/integration/github-tokens.test.ts`.

- [ ] Tests: JWT verifies with the public key and has `iss`, `iat`, `exp`; requests carry the headers; a 4xx/5xx
      becomes `GithubApiError` with status (no body echoed); tokens are cached per row + repositories,
      refreshed near expiry and forgotten on demand; a disconnect or suspend during a mint returns and caches
      nothing.
- [ ] Implement; commit `feat(github): App JWT, GitHub requests and installation tokens`.

### Task 3: Verified install flow and disconnect

**Files:** `server/services/github/install-state.ts` (signed cookie), `server/services/github/installations.ts`
(`startInstall`, `acceptSetup`, `completeInstall`, `listInstallations`, `unlinkInstallation`), routes
`server/api/workspace/github/index.get.ts`, `install.post.ts`, `installations/[installationId].delete.ts`,
`server/api/tasks/projects/[projectId]/github/index.get.ts`, `server/api/github/app/setup.get.ts`, `authorize.get.ts`; tests
`tests/github-install-state.test.ts`, `tests/integration/github-installations.test.ts`.

- [ ] Integration tests (mocked GitHub): a workspace admin links an installation listed by `/user/installations`;
      a missing, foreign or not-listed installation is refused and nothing is written; wrong `state`, another user,
      an expired cookie and a demoted admin are refused; an installation of another workspace is `taken`; relinking
      updates details; members cannot start or unlink; unlink removes the row.
- [ ] Implement; `yarn openapi:generate`; commit `feat(github): install the App on a workspace with a verified owner`.

### Task 4: Webhook route

**Files:** `server/services/github/webhooks.ts` (`verifyWebhookSignature`, `handleWebhookDelivery`),
`server/api/github/app/webhook.post.ts`; tests `tests/github-webhook-signature.test.ts`,
`tests/integration/github-webhooks.test.ts`.

- [ ] Tests: valid, wrong, missing, short and non-hex signatures; `installation.deleted` / `suspend` /
      `unsuspend` / account rename change the linked row; for unlinked installations the lifecycle state is
      recorded and nothing else changes; a repeated delivery is
      a duplicate; a failing handler leaves no delivery row; issue events are ignored and not stored.
- [ ] Implement; `yarn openapi:generate`; commit `feat(github): verified, idempotent App webhook deliveries`.

### Task 5: Workspace settings → GitHub, Tasks settings status, docs

**Files:** `components/workspace/WorkspaceGithub.vue`, `pages/workspace/index.vue`, `components/tasks/TaskGithubStatus.vue`,
`pages/tasks/settings.vue`, `docs/github-app.md`,
`playwright.config.ts` (test-only App env), `tests/e2e/tasks-github.spec.ts`.

- [ ] Card: loading skeleton, error with retry, "not set up on this server", installations with account, type and
      Suspended badge, Connect (redirects to GitHub) and Disconnect with a confirmation, the `?github=` outcome toast;
      the tab only for workspace admins; the Tasks settings status line with its link.
- [ ] Playwright: an admin follows the status line to Workspace settings, sees a seeded installation and
      disconnects it; Connect leads to the GitHub install URL (intercepted); a member sees the status line but no
      GitHub tab and gets 403 from the workspace routes; an outcome shows a toast.
- [ ] Gates: `yarn typecheck`, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, unit,
      GitHub integration tests, `tests/e2e/tasks-github.spec.ts` and `tests/e2e/tasks.spec.ts` with `--workers=2`.

---

# Part 06B — repo connections and routing (`agent/TASKS-06B-repo-connections`, stacked on 06A)

## 06B decisions (builder's call, recorded here)

- **Table `github_repo_connection`** (migration `0090`): `id`, `project_id` (cascade), `installation_row_id` (the
  `github_installation` row it was found in; cascade, so disconnecting the installation in Workspace settings removes
  its connections), `repo_id` (GitHub's numeric id), `repo_full_name` (display; Stage 07 refreshes renames),
  `label_filter` (null = none), `is_default`, `access_lost_at`, `created_by_user_id`, timestamps. Unique
  `(project_id, repo_id)`; partial unique `(installation_row_id, repo_id) where is_default` (one default per
  repository of an installation).
- **No `position` and no `auto_import` yet.** Connection order is creation order (`created_at`, then `id`), which is
  what routing needs. `auto_import` arrives with Stage 07, which uses it; a toggle that does nothing is not shown.
- **Trust:** the client sends only a GitHub repository id. The server lists the repositories of every installation
  linked to the **project's** workspace (not suspended) with that installation's token
  (`GET /installation/repositories`, 100 per page, at most 10 pages per installation) and connects the repository
  only if one of them lists it, recording that installation. A repository GitHub does not list for the workspace is 404. The repository picker shows exactly that list.
  An installation already suspended when the repositories are listed is skipped, so connecting one of its
  repositories is 404; a suspension detected only under the installation lock, after the listing, is 409.
- **Locking:** every connection write (connect, label filter, make default, disconnect) runs in one transaction that
  first locks the `github_installation` row (`for update`; all writes for that installation's repositories
  serialize, which keeps the one-default rule under concurrency), checks the installation still exists and (except
  for disconnect) is not suspended, then locks the caller's `member` and `project_member` rows and the project (`for share`) and re-checks
  that the caller is a project admin and Tasks is on. A demotion or a disconnected installation during the GitHub
  listing therefore never writes.
- **Repository access revision:** `github_installation.repository_access_revision` (migration `0091`) is bumped by
  every `installation_repositories` delivery and by an `installation` delivery that changes the repository selection.
  Connecting reads it before GitHub lists the repositories and compares it under the installation lock; if a webhook
  changed access in between, it lists again once (so a repository removed meanwhile is 404), and a second change gives
  a retryable 409.
- **Suspended installations:** label filters and "Make default" are refused (409) while the installation is suspended
  on GitHub. Connecting a repository of a suspended installation is 404 (the listing skips it), or 409 when the
  suspension is only seen under the installation lock, after the listing. Disconnecting is allowed, so a project can still clean up. Each check runs under the
  installation lock, together with the check that the installation still belongs to the project's workspace.
- **Default:** the first connection of a repository (across the workspace's projects) becomes its default.
  "Make default" moves the flag in the same transaction. Disconnecting the default passes it to the oldest remaining
  connection of that repository that still has access (else to the oldest one, so it has a default once access is
  back). A default cannot be unset directly (choose another one instead).
- **Label filters:** one label name, trimmed, 1–50 characters; matched case-insensitively. Empty clears it.
- **Who sees what:** project members see the project's connections (repository, Default, label filter, access lost)
  in Tasks settings; project admins (org owners/admins included) connect, edit and disconnect, and see the picker.
  Other projects connected to the same repository are not named (a restricted project's name must not leak): a
  non-default connection says "Another project is the default for this repository".
- **Routing** (`server/services/github/routing.ts`): `routeIssue(connections, labels)` is pure: label-filter matches in
  connection order (the first wins; the others are returned for logging), otherwise the default, otherwise nothing.
  `resolveIssueProject(repoId, labels)` loads the repository's connections and skips projects with Tasks off and
  connections whose access was lost before calling it. Unrouted issues go nowhere (decided).
- **Access lost:** `installation_repositories` `removed` marks the installation's connections of those repositories
  `access_lost_at`; `added` clears it; the installation switching from selected repositories to `all` clears it for the whole
  installation once, on that transition (deliveries that only keep reporting `all` change nothing). Every change of the
  selection goes through one helper (`applyRepositorySelection`, under the installation lock) that bumps the access
  revision and, on selected → `all`, clears the markers, whether a webhook or a verified relink sees the change first. A relink applies GitHub's selection only if the
  access revision under the lock is the one read before GitHub was asked; otherwise a webhook changed access in
  between and its newer state wins. Lost connections stay (with a warning) so the project's setup survives a mistaken removal on GitHub.
- **GitHub errors** while listing answer 502 `GITHUB_UNAVAILABLE` ("GitHub could not be reached"); nothing is written.

### Task 1: Table, routing and the connection service

**Files:** `server/database/schema/github.ts` (+ migration), `server/services/github/routing.ts`,
`server/services/github/repos.ts`; tests `tests/github-routing.test.ts`, `tests/integration/github-repos.test.ts`.

- [ ] Unit: label match (case, trim), first-match order and the losers, default fallback, nothing; lost and
      Tasks-off connections skipped by the resolver.
- [ ] Integration (fake GitHub): connect a listed repository; a repository of another workspace's installation or
      not listed is 404; a suspended installation is refused; non-admins are refused, also when demoted during the
      listing; first connection is default; make default moves it; disconnecting the default hands it on; concurrent
      first connections of one repository end with exactly one default; label filter validation.

### Task 2: Routes and webhook

**Files:** `server/api/tasks/projects/[projectId]/github/repositories.get.ts`, `connections/index.get.ts`,
`connections/index.post.ts`, `connections/[connectionId].patch.ts`, `connections/[connectionId].delete.ts`,
`server/services/github/webhooks.ts`; tests extend `tests/integration/github-webhooks.test.ts`.

### Task 3: Tasks settings card and Playwright

**Files:** `components/tasks/TaskGithubRepos.vue`, `pages/tasks/settings.vue`, `tests/e2e/tasks-github-repos.spec.ts`
(a local fake GitHub API from `tests/e2e/helpers/github-app.ts`).

- [ ] Admin connects a repository from the picker (search), sets a label filter, makes another default, disconnects;
      a member sees the list read-only; a repository removed on GitHub (signed webhook) shows "Access lost".

# Part 06C — login on the App (`agent/TASKS-06C-github-login`, stacked on 06B)

## 06C decisions (builder's call, recorded here)

- **One App config for login too.** `lib/auth.ts` registers better-auth's GitHub provider with the App's client id
  and secret only when the whole App config is valid (`readGithubAppConfig()`, the same six variables); otherwise no
  GitHub provider exists. Sign-in no longer reads `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`; they and the old
  OAuth app stay through Stage 07 for the feedback GitHub integration.
- **The pages ask the server.** `GET /api/public/auth/providers` (public, no data beyond `{ github: boolean }`) tells
  login, signup and Settings whether GitHub sign-in works, at runtime (a prebuilt image picks up its env). Without it
  the button stays, disabled, with "GitHub sign-in isn't available on this server" (decided).
- **Existing GitHub users keep their Veerify user.** better-auth looks the account up by `providerId = 'github'` and
  `accountId` = the numeric GitHub user id before anything else, and the App's OAuth answers with the same id as the
  old OAuth app. Covered by an integration test that signs in through better-auth's real callback (mocked GitHub)
  with an account row the old app wrote (plaintext token) and a changed GitHub email.
- **Token encryption: better-auth's own (`account.encryptOAuthTokens: true`)** (approved by the user 2026-12-08), keyed
  from `BETTER_AUTH_SECRET`. Key versions come from env (`BETTER_AUTH_SECRET_VERSION`, `BETTER_AUTH_SECRET_PREV` with
  `BETTER_AUTH_SECRET_PREV_VERSION`, `server/utils/auth-secrets.ts`) so a key keeps its version across rotation; a
  previous secret without an explicit current version is refused at startup. Not `server/utils/secrets.ts`
  (`SECRETS_ENCRYPTION_KEY`): better-auth itself reads, refreshes and rewrites these tokens (sign-in, `getAccessToken`
  for Stage 07), so they must be in the format it decrypts. better-auth still reads plaintext rows.
- **Backfill:** `server/services/auth/oauth-token-backfill.ts` encrypts plaintext access, refresh and id tokens of
  `account` rows in place with better-auth's own encryption, 100 rows at a time, each with a compare-and-set update
  (only if the stored value is still the plaintext it read), so concurrent app instances and reruns are safe. A
  token already encrypted (better-auth's envelope, or its legacy hex format) is skipped. A Nitro plugin runs it once
  at server start, in the background; it logs a fixed message and counts only (a failed write's error message, which carries the
  bound tokens, is never logged). (Not in `yarn db:migrate`: the auth config
  needs the Nuxt aliases that the migration scripts do not load.)
- **Tokens stay on the server:** better-auth's HTTP endpoints `/get-access-token` and `/refresh-token` are disabled
  (`disabledPaths`), so no browser can read or refresh a user's GitHub tokens; server code (Stage 07) uses
  `auth.api.getAccessToken`, which the block does not affect.
- **One GitHub identity, one Veerify user:** a partial unique index on `account (provider_id, account_id) where
provider_id = 'github'` (migration `0093`), so racing OAuth callbacks cannot link one GitHub id twice. Migration
  `0092` (custom SQL) runs first and stops with an explanation and a query to list them if duplicates already exist.
- **No implicit linking** (`accountLinking.disableImplicitLinking`): a GitHub sign-in whose verified email matches a
  Veerify user without a GitHub account is refused, not linked; linking only happens explicitly from Settings. This
  also means a password user who never connected GitHub cannot start using "Sign in with GitHub" without connecting
  it in Settings first.
- **Connected accounts** (Settings → Security): shows whether GitHub is connected (with the GitHub login), Connect
  (better-auth `linkSocial`, back to Settings) and Disconnect (`unlinkAccount`; better-auth refuses to remove the last
  way to sign in). Linking a GitHub account whose email differs from the Veerify email is allowed
  (`allowDifferentEmails`): the user is signed in and consents on GitHub.
- **`user.githubId` / `githubLogin`:** whenever a GitHub account is created, linked from Settings or signs in,
  `githubId` follows the account row and `githubLogin` comes from the profile better-auth's GitHub provider read on
  github.com in that same callback (handed over by `mapProfileToUser`, keyed by the GitHub id); no token is sent
  anywhere else, also not to a `GITHUB_API_URL` override; both are cleared when it is unlinked.
- **`github_app_authorization` `revoked`:** the webhook clears the stored tokens of that GitHub user's account rows
  (the user can still sign in; Stage 07 falls back to the installation token).
- **Old feedback integration kept (user decision 2026-12-08):** "We still want to be able to automatically create GitHub
  issues from feedback." 06C does not remove `github_integration` / the old `github_issue_link`, their routes, the
  Feedback settings GitHub tab, the feedback list and CSV GitHub column or auto-created issues. That integration keeps
  using the old OAuth app (`GITHUB_CLIENT_*`, callback `/api/auth/callback/github/integration`); only sign-in moves to
  the App. Stage 07 ports it (below) and only then removes it.

### Deploy steps (also in `docs/github-app.md`)

1. Register the App and set the six `GITHUB_APP_*` variables (06A) — before or with the 06C deploy.
2. Add the App's sign-in callback (`/api/auth/callback/github`) to its Callback URLs.
3. If the deployment already sets `BETTER_AUTH_SECRET_PREV`, set `BETTER_AUTH_SECRET_VERSION=1` and
   `BETTER_AUTH_SECRET_PREV_VERSION=0` before deploying (the app refuses to start otherwise); version 2 is only for
   actually replacing the current key later.
4. Deploy 06C. GitHub users sign in on the App; GitHub asks them to authorize once. Tokens are encrypted at start.
5. Keep `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` and the old OAuth app until 07D: the feedback GitHub integration
   used them. 07D (#186) removed both; delete the old OAuth app.

# Stage 07 — what it inherits from Stage 06 (user decision 2026-12-08)

> **Historical.** What shipped: step 1 in 07C2; step 2 was built in 07C2 and then dropped, with the whole old
> integration and `GITHUB_CLIENT_*`, in 07D (#186), 2026-12-10, as there were no customers to move. Nothing below is
> still to do; do not bring the old integration or its migration back.

The plan as decided on 2026-12-08: the old feedback GitHub integration stays until Stage 07 has replaced it:

1. **Auto-create a GitHub issue from feedback on the App:** a per-project setting next to the 06B repository
   connections (which connected repository new feedback goes to, and whether to create issues automatically), issues
   created with the installation token (or the acting user's token), linked through `task_feedback_link` →
   `github_issue_link` or an equivalent feedback link.
2. **Migrate the old settings:** for each `github_integration` row, find the matching repository among the
   workspace's installations, create the connection and the auto-create setting, and carry the existing feedback ↔
   issue links over; projects whose repository the App cannot reach are reported, not dropped.
3. **Only then remove** the old integration: `github_integration`, the old `github_issue_link`, its routes and UI,
   `GITHUB_CLIENT_*`, and tell deployments to delete the old OAuth app.
