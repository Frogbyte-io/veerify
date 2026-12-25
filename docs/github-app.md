# GitHub App

Veerify talks to GitHub through one GitHub App. A workspace admin installs it on a GitHub account or organization from
**Workspace settings → GitHub**; project admins then connect repositories to projects (Stage 06B), and tasks sync with
issues (Stage 07). "Sign in with GitHub" and Settings → Integrations → Connected accounts run on this App too.

Plan and decisions: `docs/plans/2026-12-06-tasks-module/stage-06-github-app.md`. Code: `server/services/github/`.

## Register the App

Self-hosters register their own App; app.veerify.io uses Frogbyte's. Replace `https://veerify.example.com` with your
dashboard URL (`BETTER_AUTH_URL`).

1. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App** (for an organization: Organization
   settings → Developer settings → GitHub Apps).
2. Fill in:

   | Setting                                                | Value                                                                             |
   | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
   | GitHub App name                                        | `Veerify` (or `Veerify Staging`, `Veerify Dev`)                                   |
   | Homepage URL                                           | `https://veerify.example.com`                                                     |
   | Callback URL 1                                         | `https://veerify.example.com/api/auth/callback/github`                            |
   | Callback URL 2                                         | `https://veerify.example.com/api/github/app/authorize`                            |
   | Expire user authorization tokens                       | On                                                                                |
   | Request user authorization (OAuth) during installation | **Off**                                                                           |
   | Enable Device Flow                                     | Off                                                                               |
   | Setup URL                                              | `https://veerify.example.com/api/github/app/setup`                                |
   | Redirect on update                                     | On                                                                                |
   | Webhook → Active                                       | On                                                                                |
   | Webhook URL                                            | `https://veerify.example.com/api/github/app/webhook`                              |
   | Webhook secret                                         | A random value, for example `openssl rand -hex 32`                                |
   | Repository permissions                                 | Issues: **Read and write**; Metadata: **Read-only**; Pull requests: **Read-only** |
   | Organization permissions                               | Members: **Read-only**                                                            |
   | Account permissions                                    | Email addresses: **Read-only**                                                    |
   | Subscribe to events                                    | **Issues**, **Issue comment**, **Label**, **Pull request**                        |
   | Where can this GitHub App be installed?                | Any account (or "Only on this account" for a private App)                         |

   Installation, installation repositories and authorization-revoked events reach every App without a checkbox.
   **Label** (renames and deletes of mapped labels) needs only the Metadata permission every App has, so existing
   installations are not asked to approve anything again; tick it in the App's settings. Without it, mappings still
   work: names are refreshed whenever the mapping dialog lists labels, and pushes use label node ids.

   **Pull request** (#230: pull requests connected to tasks) needs Pull requests: Read-only. Adding that permission to
   an existing App asks each installation's owner to approve it on GitHub; until they do, no pull request deliveries
   arrive and tasks simply show none. A pull request is connected to a task when its title or body closes or refers
   to the task's linked issue (`fixes #12`, `refs owner/repo#12`, the issue URL), or when its title or branch names the
   task key (`TEAM-42`). Nothing is written to GitHub for pull requests.

3. After saving: note the **App ID** and the **Client ID**, **generate a client secret**, and **generate a private
   key** (a `.pem` file downloads).

## Environment

Set all six, or GitHub stays off (Workspace settings → GitHub then says GitHub is not set up, and the App routes answer 503):

| Variable                    | Value                                                                     |
| --------------------------- | ------------------------------------------------------------------------- |
| `GITHUB_APP_ID`             | The numeric App ID                                                        |
| `GITHUB_APP_SLUG`           | The slug in the App's public URL `https://github.com/apps/<slug>`         |
| `GITHUB_APP_CLIENT_ID`      | The Client ID                                                             |
| `GITHUB_APP_CLIENT_SECRET`  | The client secret                                                         |
| `GITHUB_APP_PRIVATE_KEY`    | The `.pem` content with newlines written as `\n`, or `base64 -w0 key.pem` |
| `GITHUB_APP_WEBHOOK_SECRET` | The webhook secret                                                        |

A partial or invalid set (for example a non-numeric App ID or a key that is not an RSA private key) logs one warning
naming the problem, never the values. Keep these out of the repository; rotate the client secret, private key or
webhook secret on GitHub and update the env together.

## How installing works

1. **Connect GitHub** (workspace owners and admins, browser session) sets a 15-minute signed cookie and opens GitHub's
   install page.
2. GitHub returns to the **Setup URL** with an installation id. Veerify keeps it only as a candidate and, when GitHub
   brings back the flow's `state`, sends the browser through GitHub's OAuth page (no prompt when the user already
   authorized the App). Without `state` (for example after saving an existing installation's settings) Veerify asks on a
   page (`/workspace/github-confirm`) that shows only the target workspace; Continue runs GitHub's OAuth check, and
   only after it the page shows the verified account and links it when the user confirms.
3. The **OAuth callback** links the installation only if the OAuth `state` matches the cookie, the same user is still a
   workspace admin, GitHub lists the installation among the user's installations, the App JWT reads it as this
   App's, and the user administers its account (is that personal account, or an active admin of that organization;
   this is what needs the Members permission). Veerify then asks GitHub to revoke the OAuth token (best effort) and never stores it; nothing from the browser is
   trusted.

One installation belongs to one workspace. Disconnecting in Veerify keeps the App installed on GitHub; uninstall it
from the installation's settings on GitHub. Uninstalling or suspending on GitHub reaches Veerify by webhook.

Known limitation: on the confirmation page path, GitHub checks the user's admin rights on the account once, when they
press Continue. If those rights are removed on GitHub in the few minutes before they press Connect, the link still
goes through (the install flow expires after 15 minutes).

## Sign in with GitHub

The login and signup pages and **Settings → Integrations → Connected accounts** use the App's OAuth client (better-auth's
GitHub provider, callback `/api/auth/callback/github`). Without a valid App config the GitHub button stays, disabled,
with "GitHub sign-in isn't available on this server".

- A user is matched to GitHub by the numeric GitHub user id, never by email, so people who signed in with the old
  GitHub OAuth app keep their Veerify user (GitHub asks them to authorize the App once).
- OAuth tokens are stored encrypted with better-auth's versioned secrets (`BETTER_AUTH_SECRET`). Each key keeps its
  version (see "Secret key versions" below, also for deployments that already set `BETTER_AUTH_SECRET_PREV`). Tokens
  stored in plaintext before are encrypted by a background job each server start launches (it does not hold up
  startup, so they can stay plaintext for a short while after the server is ready; idempotent; logs counts only).
- A GitHub sign-in is never linked to an existing Veerify user because the emails match: people connect GitHub
  themselves in Settings → Integrations. One GitHub account belongs to one Veerify user (unique index), and a Veerify
  user has at most one GitHub account (`allowGithubAccountCreate`, an account create hook; a second link answers
  `target_has_github`). Unique indexes enforce one GitHub account and one password per user when requests race;
  `server/services/auth/account-adapter.ts` turns their refusals into the same answers (#234).
- better-auth never removes someone's last way to sign in. When GitHub is someone's only sign-in, Disconnect opens a
  dialog that sets a password first (`POST /api/user/password`: a sign-in from the last 24 hours, measured from the
  session's creation; the account's email is told), then unlinks. With an older sign-in it offers the email link to
  `/reset-password` instead, which also creates the password login.
- Moving a GitHub account to another Veerify user (`server/services/auth/github-move.ts`): Connect GitHub on the target
  fails with `account_already_linked_to_different_user`, and Settings offers **Move GitHub to this account**. That starts
  better-auth's Connect GitHub on the server (`POST /api/user/github-move`) and records a one-use, 10-minute request for
  exactly that OAuth state (in `verification`). In that callback, after better-auth checked the state cookie and read
  the profile on github.com, `mapProfileToUser` moves the account row; better-auth then stores the new tokens on it as
  for any Connect GitHub. `handleAuthRequest` (`lib/auth.ts`) gives each callback the scope that holds its state. The
  previous user is emailed and can still sign in by email link or password reset. A cancelled or expired move, or any
  other Connect GitHub, moves nothing.
- Revoking the App's authorization on GitHub deletes the stored tokens of that user (webhook
  `github_app_authorization`).

### Secret key versions (upgrading)

From this version, `BETTER_AUTH_SECRET` keys carry explicit versions (`BETTER_AUTH_SECRET_VERSION`, default 1, and
`BETTER_AUTH_SECRET_PREV_VERSION`, default one below), because encrypted data records the version of its key.

- **No `BETTER_AUTH_SECRET_PREV` set today:** nothing to do (the key is version 1).
- **`BETTER_AUTH_SECRET_PREV` already set** (an earlier rotation): the app refuses to start until versions are set.
  Keep both secrets and set `BETTER_AUTH_SECRET_VERSION=1` and `BETTER_AUTH_SECRET_PREV_VERSION=0` before deploying:
  those are the versions their data already carries. Do not apply the rotation recipe to this pair.
- **Replacing the key later:** move the current secret to `BETTER_AUTH_SECRET_PREV` with its version
  (`BETTER_AUTH_SECRET_PREV_VERSION`), set the new secret and raise `BETTER_AUTH_SECRET_VERSION` by one (2 the first
  time).

### Moving sign-in off the old GitHub OAuth app

Veerify used to sign in with a separate GitHub OAuth app (`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`), which also
served the old per-project feedback GitHub integration. That integration was removed in Stage 07D (#186); feedback is
filed through the App. To switch sign-in:

1. Register the App and set the six `GITHUB_APP_*` variables (above), with `/api/auth/callback/github` among its
   Callback URLs. Do this before or together with deploying the version where sign-in uses the App.
2. Deploy. GitHub users sign in through the App; GitHub asks each of them once to authorize it. Their account rows are
   found by GitHub user id, so nobody gets a second Veerify user.
3. **Delete the old OAuth app** on GitHub and remove `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` from the deployment:
   nothing reads them since Stage 07D, which removed the old feedback integration and its tables
   (`github_integration`, `github_issue_link`).

If the deploy happens without the App variables, GitHub sign-in is disabled until they are set; GitHub users can sign
in with a magic link or "Forgot password" on the same email in the meantime.

## Repositories and routing

Project admins connect repositories in **Tasks settings → GitHub repositories**. The picker lists the repositories
the workspace's connected GitHub accounts give the app access to (read from GitHub with each installation's token,
up to 1,000 repositories per installation); Veerify connects a repository only if GitHub lists it for the workspace.
The first project that connects a repository is its default; another project can take the default over.

A new issue goes to the project whose connection's label filter (one label name, any case) matches one of the
issue's labels, the oldest connection first; otherwise to the repository's default project; otherwise nowhere.
Repositories removed from the app's access on GitHub show "Access lost" and route nothing until they are added back.

## Webhooks

`POST /api/github/app/webhook` checks `X-Hub-Signature-256` on the raw body (HMAC-SHA256, constant-time) before
parsing, and applies each `X-GitHub-Delivery` once (`github_webhook_delivery`); a failed delivery can be redelivered
from the App's **Advanced** tab. Handling a delivery never calls GitHub. Deliveries are kept 7 days
(`tasks:github-deliveries-prune`, daily; GitHub redelivers for 3).

## Issue sync (GitHub → Veerify)

`issues` and `issue_comment` deliveries sync into tasks (`server/services/github/sync-inbound.ts`):

- **Import.** Repositories connect with automatic import off; a project admin turns it on per repository in Tasks
  settings → GitHub repositories (connections made before automatic import existed have no answer and count as off). An
  open issue that routes to a project with automatic import and is assigned to someone who can open that project becomes
  a Backlog task with its title, body, `type:*` / `priority:*` labels and those assignees. With "Which issues: All open
  issues" (`auto_import_scope = 'all'`) unassigned issues, and issues assigned only to people outside the project, are
  imported too, without those assignees. An issue assigned or labeled later is imported then. One task per issue,
  always.
- **Updates.** Title, body, open / closed (closed → Done, reopened → Todo), type, priority and assignees follow
  GitHub, merged against the last synced snapshot: a field changed on both sides is a conflict and neither side is
  overwritten. Comments sync both ways; GitHub comments arrive as public task comments, never internal ones. An issue
  closed on GitHub completes the feedback linked to its task (`closed` for "not planned").
- **Deleted and transferred issues** keep their task with a broken-link badge, unless the issue moved to another
  repository connected to the same project, which the task follows.
- **Private and internal repositories.** Synced issue titles, bodies and comments are visible to everyone who can open
  the project. For anything but a public repository a project admin must confirm that when connecting it (or later,
  from the banner in Tasks settings); until then nothing of it is imported or synced. Connections made before this
  have an unknown visibility and need the same confirmation. A repository made private stops syncing until confirmed.
  Webhooks only ever make a stored visibility more restrictive; a repository becomes public again in Veerify only from
  GitHub itself (the repository picker, or a read of the repository) or an admin's confirmation.
- **Paused.** A task syncs only while its project has Tasks on and the repository connected with access; otherwise it
  shows "Not syncing" and deliveries are ignored. Disconnecting never changes anything on GitHub.
- GitHub users are matched to Veerify users by their GitHub account (Settings → Integrations or GitHub sign-in).

## Issue sync (Veerify → GitHub)

Task and comment changes on a linked task go to its issue through an outbox (`github_sync_op`, written with the
change; `server/services/github/outbox.ts`, `sync-worker.ts`, `sync-outbound.ts`):

- **Worker.** Runs right after a change commits (in-process) and every minute (`tasks:github-sync`, or
  `GET /api/cron/tasks-github-sync`). Ops are claimed with `for update skip locked`, so several instances never send
  one twice; a burst of edits is one op, and title / description edits wait 3 seconds. Each push reads the issue
  first, applies GitHub's changes to the task, and writes only what is left (labels and assignees are added and
  removed one by one, never replaced; GitHub-only assignees and other labels stay).
- **Which token.** A change goes out with the GitHub token of the person who made it (a comment: its author) when they
  signed in with GitHub, else with the App's installation token; comments sent with the installation token start with
  `**Name** (via Veerify):`. Reads, label creation and repository reads always use the installation token. User tokens
  stay encrypted in Better Auth's account rows (older plaintext rows are encrypted at startup) and installation
  tokens only in memory; neither is copied to logs,
  outbox rows or responses.
- **Failures** retry with GitHub's `Retry-After` / rate-limit reset, else 60 s doubling to 15 minutes, and are never
  dropped; the task shows "Sync pending" with the reason. A change GitHub refuses (422, or a title over 256
  characters) is not retried and shows until the field changes. Below 10% of an installation's rate limit, background
  reads wait for the reset; pushes still go.
- **Create GitHub issue** on a task (task page, or "Also create GitHub issue" in quick-create) creates and links an
  issue in one of the project's connected repositories. Deleting a linked task closes its issue (not planned).
  Internal comments never leave; making a synced comment internal deletes it on GitHub.
- **Conflicts** (a field changed on both sides) notify the task's assignees ("GitHub sync" notification setting) and
  are resolved on the task page: keep Veerify's value, take GitHub's, or write a new title or description.

## Labels (Tasks label mapping)

Repository settings → Labels (Tasks settings → GitHub, `server/services/github/labels.ts`) maps a repository's GitHub
labels to the project's Tasks labels, one to one per repository; nothing is mapped by default. `type:*`, `priority:*`
and routing labels are reserved. On a two-way repository mapped labels sync both ways on linked issues, merged as sets
(a label changed on one side wins, never a conflict); unmapped labels stay on their own side. On a GitHub → Veerify
only repository GitHub's mapped label changes reach tasks and nothing is sent back; Tasks labels never on GitHub stay
on the task. Pushes add and remove labels by node id through
GraphQL (`issue_labels` ops, `sync-labels.ts`), never by name, so nothing is created on GitHub. A label renamed on
GitHub keeps its mapping; a deleted one drops it (the Tasks label stays). Mapping a label ends with the union of both
sides on existing linked issues of a two-way repository (on a one-way one, only on the task); a task already at its
20-label cap leaves a GitHub label it has no room for on GitHub only, never removing it there.

## Reconcile (missed webhooks)

`tasks:github-reconcile` (every 10 minutes, or `GET /api/cron/tasks-github-reconcile`; `server/services/github/reconcile.ts`)
catches what webhooks missed, cheaply: per installation it fingerprints up to 2,000 eligible linked issues due a look
(GraphQL, 25 per request; open issues every sweep, the longest waiting first) and reads only the ones that changed; lists recently updated open issues of auto-import repositories, so an
issue whose `opened` or `assigned` delivery was lost is still imported; and applies renames, restored or lost access and
repositories moved between installations of the workspace from the installation's repository list. Opening a task also
reads its issue (at most once a minute). Below 10% of an installation's rate limit it waits for the reset.

## Feedback on the App

Feedback settings → GitHub (project admins) chooses how posts reach GitHub: **Task + GitHub issue** (a Backlog task
linked to the post, whose issue syncs with the task; needs Tasks) or **GitHub issue only** (an issue with the post's
text and a link back; only its open / closed state syncs; works with Tasks off), the repository (a two-way connection;
it can be connected from there too) and whether every new post is filed automatically. The feedback list offers
"Create task + issue" / "Create GitHub issue" per post. Issues are created in the background with the installation
token; the post moves from open to in progress once the issue exists, and closing the issue completes the post (not
planned closes it). A post gets at most one issue.

The post's page can also **link an existing issue** of that repository (search by words, number or address; #17), also in
a GitHub → Veerify only repository, since nothing is written to GitHub. An issue that is a task of the project is linked
through the task, which several posts may share; any other issue belongs to one post. An open issue moves an open post to
in progress and closing it completes the post; linking a closed one leaves the status alone. Unlinking keeps the issue
and the post's status, and disconnects a task with the same issue from the post. A private repository needs its sharing
confirmed first, because its issue titles are shown.

The older per-project OAuth integration (and its move to the App) was removed in Stage 07D (#186): its tables,
routes, webhook and `GITHUB_CLIENT_*` variables are gone, and nothing of it is migrated.

## Local development

Register a separate dev App with `http://localhost:3000/...` callback and setup URLs, and forward webhooks to your
machine with a tunnel (for example `npx smee-client --url https://smee.io/<channel> --target
http://localhost:3000/api/github/app/webhook`). Tests never call GitHub: they use a generated key and a stubbed
`fetch` (`tests/helpers/github-mock.ts`).

The GitHub Playwright specs need a server started by Playwright: only that server gets the fake App (whatever
`GITHUB_APP_*` your `.env` holds). With `PLAYWRIGHT_BASE_URL`, or another server already listening on
`PLAYWRIGHT_PORT`, they stop before any GitHub action with an explanation: with `PLAYWRIGHT_BASE_URL` at once, and
otherwise each spec first sends a ping signed with the fake App's per-run webhook secret, which only the server
Playwright started in that run accepts.
