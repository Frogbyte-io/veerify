# Stage 07 — GitHub Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two-way sync between tasks and GitHub issues on the Veerify GitHub App: issues routed to a project become
tasks, task edits and comments reach the issue as the person who made them, conflicts are shown instead of lost, a
reconcile job catches what webhooks missed, and a pick-and-import page lists the rest. The old feedback → GitHub
integration moves onto the App and is then removed.

**Architecture:** Stage 07 is well over the ~3000-line budget, so it ships as four stacked PRs split by feature:

- **07A — inbound sync** (`agent/TASKS-07A-sync`, this PR, stacked on 06C):
  - `task_github_issue` (link + last-synced snapshot), `task_github_comment`, `task.conflict`,
    `github_repo_connection.auto_import` (chosen explicitly per connection; builds on 06B's default per installation +
    repository and its installation-scoped `resolveIssueProject`), and the `github_sync_op` table (07A only queues
    `comments_read`);
  - the field mapping (`server/services/github/mapping.ts`) and the three-way merge (`merge.ts`), shared with 07B;
  - `issues` and `issue_comment` webhooks → tasks and comments: auto-import, field updates, comments, deleted and
    transferred issues, repository renames and transfers between installations;
  - GitHub state on the task DTO, card badges (conflict, unassigned, broken, not syncing), the issue link on the task
    page; the auto-import question in the connect flow and the one-time banner for existing connections (both removed again by PR #160);
    `taskHasGithubLink` made real; delivery pruning.
- **07B — outbound sync, conflicts and reconcile** (`agent/TASKS-07B-push`, stacked on 07A):
  - `github_sync_op` (a Postgres outbox) and its worker: field pushes, comment create / edit / delete, close on
    delete, with the acting user's token or the installation token, retries, backoff and the quota guard;
  - "Create GitHub issue" from a task (task page and quick-create);
  - an `issue_labels` op kind reserved for Stage 08B's label pushes (below);
  - conflict notification and the resolve dialog;
  - the `tasks:github-reconcile` job (fingerprints, aliased GraphQL batches, pacing, ETags) and the "since" sweep
    that catches missed `opened` / `assigned` deliveries.
- **07C — repository settings, import picker and feedback on the App** (`agent/TASKS-07C-import-feedback`, stacked
  on 07B):
  - per connected repository (decided 2026-12-08, revised the same day): an **Import issues…** button and a
    **Settings** modal with "Sync direction" (Two-way / One-way, new `sync_direction`), "Create tasks from new issues"
    (Off by default / Assigned to project members / All issues; `auto_import` widened to an enum), "Status for new
    tasks" (Backlog / Todo) and the routing label (renamed from "Label filter"); Stage 08B adds the label mapping to the
    same modal. Connecting asks nothing about importing;
  - the pick-and-import page, also opened from a repository row filtered to that repository, with "Select all matching";
  - feedback → GitHub on the App: a per-project choice of **task + GitHub issue** or **GitHub issue only**
    (`feedback_github_issue` for the latter), the manual action and auto-create; an issue closed on GitHub always
    completes its linked feedback;
  - the legacy migration: old `github_integration` settings and feedback ↔ issue links onto the App as "issue only",
    with a report;
  - the feedback list and CSV read issue links through tasks and `feedback_github_issue`.
- **07D — remove the old integration** (`agent/TASKS-07D-legacy-removal`, stacked on 07C; merged only when the
  legacy report is empty in production or the user accepts what is left): drops `github_integration`, the old
  `github_issue_link`, their routes, UI and `GITHUB_CLIENT_*`.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, better-auth 1.5 (`auth.api.getAccessToken`),
Nitro scheduled tasks (`server/services/scheduler`), vitest (unit + `tests/integration` with a mocked `fetch`),
Playwright with the local fake GitHub API (`tests/e2e/helpers/github-app.ts`), Options API pages and components.

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Statuses; GitHub sync → GitHub → Veerify, Veerify →
GitHub, Conflict rule, Pick-and-import, Rate limits and failures, Efficient reads; Mentions; Notifications) and the
end of `stage-06-github-app.md` (what Stage 07 inherits). Base: the stage 01–06 plans and the code at 06C (96c9bd5).

## User decisions this plan follows

- One task per GitHub issue, always.
- Unrouted issues are not imported automatically (no label match and no default → no task).
- Disconnecting (an installation or a repository) only removes things from Veerify; nothing is changed on GitHub.
- The old feedback → GitHub issue auto-create keeps working until its replacement on the App ships and projects are
  migrated (07C), and only then is it removed (07D).
- User tokens are encrypted by better-auth and read or refreshed on the server only, through `auth.api`.
- Tests never contact GitHub: a fake App and a mocked API, as in 06A / 06B.

## Decisions (builder's call, recorded here)

### Data

- **New link tables, new names.** The old `github_issue_link` (feedback ↔ issue of the old integration) is still in
  use until 07D, so the design's "new `githubIssueLink`" is named **`task_github_issue`** and **`task_github_comment`**
  (in `server/database/schema/github.ts`). Nothing is renamed later.
- **`task_github_issue`** (07A): `id`, `task_id` (unique, cascade), `installation_row_id` (the installation the link was
  made through; set null on delete), `repo_id` (bigint), `repo_full_name` (display, refreshed), `issue_number`,
  `issue_id` (bigint, GitHub's database id), `issue_node_id`, `state` (`pending_create` | `linked` | `broken`),
  `broken_reason` (`deleted` | `transferred` | `not_found`), the **snapshot** (what both sides agreed on last):
  `snap_title`, `snap_body`, `snap_open` (bool), `snap_state_reason`, `snap_assignee_ids` (bigint[], GitHub user ids),
  `snap_type_label`, `snap_priority_label`; `remote_updated_at` (the newest `issue.updated_at` applied), `synced_at`,
  the reconcile fields (07B: `fingerprint` jsonb, `next_read_at`, `read_failures`, `comments_full_read_at`), the push
  state (07B: `sync_error`, `sync_error_at`), `created_by_user_id`, timestamps.
  - Unique `(repo_id, issue_number)` and unique `issue_node_id` (both nullable while `pending_create`): one task per
    issue is a database constraint, not only a check.
  - Links are never deleted while their task exists: a soft-deleted task keeps its link, so its issue is never
    imported again (design).
- **`task_github_comment`**: `task_comment_id` (primary key, cascade), `issue_link_id` (cascade), `github_comment_id`
  (bigint, unique, null while `pending`), `state` (`pending` | `linked` | `deleted`), `snap_body` (the GitHub-side
  text last agreed), `remote_updated_at`, `pending_nonce` (07B), timestamps.
- **`task.conflict`** (jsonb, null when clean): `{ fields: { [field]: { veerify, github, detectedAt } } }` for
  `title`, `description`, `assignees`, `type`, `priority`, `open`.
- **`github_repo_connection.auto_import`** (bool, **nullable, no default**; decided 2026-12-08): `null` means the admin
  has not chosen yet and counts as off. The connect flow asks explicitly ("Import issues assigned to project members
  automatically?" Yes / No, nothing preselected) and the connect route requires `autoImport` (zod, 400 without it).
  Existing 06B connections stay `null` and get a one-time banner in Tasks settings → repositories, for project admins
  ("Choose whether issues from acme/web are imported automatically", Yes / No per connection) until each is set; it can
  be changed later with the same control. Members see the choice read-only.
  - **Superseded (user decision 2026-12-08, later the same day):** connecting asks nothing about importing and new
    connections start with import off. PR #160 removes the connect question and the one-time banner. 07C widens the
    column into a not-null enum, `off` (default) | `assigned` | `all` (Repository settings below): `true` becomes
    `assigned`, `false` and `null` become `off`.
- **`github_repo_connection.sync_direction`** (07C, decided 2026-12-08): `two_way` (default) | `one_way`. One-way means
  GitHub → Veerify only (Repository settings below).
- **Default per installation + repository: not in 07A.** 06B (#146) makes the default unique per
  `(installation_row_id, repo_id)`, and `resolveIssueProject(installationId, repoId, labels)` routes only among the
  delivering installation's connections. 07A builds on both unchanged.
- **`feedback_github_issue`** (07C, decided 2026-12-08): the "GitHub issue only" link, feedback ↔ issue without a task:
  `id`, `feedback_id` (unique, cascade), `connection_id` (set null), `installation_row_id` (set null), `repo_id`,
  `repo_full_name`, `issue_number`, `issue_id`, `issue_node_id` (unique), `state` (`pending_create` | `linked` |
  `broken`), `issue_open`, `issue_state_reason`, `remote_updated_at`, timestamps. Unique `(repo_id, issue_number)`.
  It syncs only the issue's open / closed state back to the feedback; title and body are not synced afterwards.
- **`github_sync_op`** (table in 07A, which only queues `comments_read`; worker and other kinds in 07B; the outbox; Postgres, like `support_outbound_delivery`): `id`, `kind`
  (`issue_create`, `issue_push`, `issue_close`, `comment_push`, `comment_delete`, `issue_read`, `comments_read`,
  `feedback_issue`; 07B also reserves `issue_labels` for Stage 08B), `task_id?`, `feedback_id?` (for `feedback_issue`, which has no task), `task_comment_id?`, `github_comment_id?` (for deletes after the comment row is gone),
  `actor_user_id?`, `not_before`, `attempts`, `last_error` (our message, never GitHub's body), `locked_until`,
  timestamps. Partial unique `(kind, task_id, coalesce(task_comment_id, ''))` while pending, so a burst of edits is one
  row: the worker pushes whatever differs **at send time**, never a queued payload.
- Migrations only via `yarn db:generate` (07A starts at `0094`, after 06C's `0093`).

### Field mapping (`server/services/github/mapping.ts`, pure)

| Task                    | Issue                                             | Rule                                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| title                   | `title`                                           | as is (GitHub max 256; longer local titles are refused at push with a clear error, not cut)                                                                                                                                                             |
| description             | `body`                                            | `toGithubMarkdown` / `fromGithubMarkdown` (mentions below); `null` body = `''`                                                                                                                                                                          |
| status Done / not Done  | `state` closed / open                             | closed (any `state_reason`: completed, not_planned, duplicate) → Done; reopened → Todo; leaving Done reopens; Done closes with `state_reason: completed`. Backlog / Todo / In progress / Review are local only.                                         |
| type                    | one `type:bug` / `type:story` / `type:task` label | exactly one known `type:*` label sets it; none or several → unchanged. Push removes our other `type:*` labels and adds the one; creates the label if missing.                                                                                           |
| priority                | `priority:low` … `priority:urgent`                | same rule; `none` = no `priority:*` label                                                                                                                                                                                                               |
| assignees               | `assignees`                                       | by **numeric GitHub id** ↔ `account.accountId` (`providerId = 'github'`) of a user who can open the project. GitHub assignees who are not such users are kept on GitHub (push adds / removes only the difference) and shown read-only on the task page. |
| other labels, milestone | —                                                 | not mirrored; labels are kept on GitHub untouched and used for routing                                                                                                                                                                                  |
| comments                | issue comments                                    | non-internal only; below                                                                                                                                                                                                                                |

- **Mentions:** `@[Name](user:<id>)` → `@login` when that user has a GitHub account, else the plain name. Incoming
  `@login` → a mention node (and a `task_mention` + notification) when the login's GitHub id belongs to someone who can
  open the project; otherwise left as text. Comparison always happens in **GitHub form**: the local value is converted
  with `toGithubMarkdown` and compared with the snapshot, so a lossy conversion (a plain-text name) never looks like an
  edit.
- **Comments posted with the installation token** are prefixed `**Mara** (via Veerify):` (design). The prefix is part
  of the GitHub-form text and of `snap_body`, and is stripped when such a comment comes back (it is ours already).
- **Incoming authors:** a GitHub author whose id maps to someone who can open the project is stored as that user
  (`author_user_id`) with `github_author` too; anyone else only as `github_author` (login, avatar). Incoming comments
  are never internal.
- Pull requests are ignored (`issue_comment` on a PR has `issue.pull_request`).
- Personal tasks never sync (no project, no connection); a linked task cannot move to personal space
  (`taskHasGithubLink` returns the truth from 07A).

### Three-way merge and conflicts (`server/services/github/merge.ts`, pure, used both ways)

- Per field: `local` (task, in GitHub form), `remote` (issue), `base` (snapshot).
  - `local == remote` → converge: snapshot = that value (this is also what makes **echoes of our own writes harmless**:
    a webhook carrying the value we just pushed finds `remote == local`).
  - only `remote != base` → apply remote to the task, snapshot = remote.
  - only `local != base` → push (07B), snapshot = what GitHub answers.
  - both differ from `base` and from each other → **conflict**: neither side is changed, the field goes into
    `task.conflict` (newest values replace older ones while it is open), the task shows the badge, assignees get
    `task_sync_conflict` (07B). Other fields still sync.
- **Assignees** merge as sets (adds and removes from each side applied to the base); a conflict only when one side
  removes what the other adds.
- **Resolve** (07B): pick Veerify, GitHub or edit, per field. The chosen value is written to the task and pushed; the
  snapshot is left at the old base, so the push sees it as a local change and the next answer from GitHub becomes the
  snapshot.
- **Comments:** newest `updated_at` wins per comment (design). A GitHub delete deletes locally; a local delete deletes
  on GitHub; an edit racing a delete loses.
- 07A ships before pushes exist: a local edit to a linked task simply stays `local != base` and is pushed by 07B's
  first sweep. Inbound changes in 07A already use the full merge, so nothing is overwritten in between.

### Inbound (07A)

- The 06A route adds `issues` and `issue_comment` to `HANDLED_EVENTS`; still one transaction per delivery with the
  delivery row, so a failure rolls back and GitHub's redelivery is applied again. The handler is **database-only**
  (no GitHub calls, well under GitHub's 10 s): reads it needs (an imported issue's existing comments) are queued as
  `comments_read` ops for 07B's worker (07A enqueues them; 07B runs them).
- **Who may touch what:** the event's `installation.id` must be a linked, not suspended `github_installation`; a link
  is updated only when the event's installation is the link's installation or another installation of the **same
  workspace** that has the repository connected. Events for unlinked installations are acknowledged and ignored.
- **Ordering:** per issue, an advisory transaction lock on `('github-issue', repo_id, issue_number)` serializes
  deliveries, pushes' write-back and the reconcile. Every `issues` action carries the full issue, so it is applied as
  "the issue is now this" (`applyIssueState`), and skipped when `issue.updated_at < remote_updated_at` (an older
  delivery that came late). Equal timestamps apply (idempotent). Comments do the same with `comment.updated_at`.
  Lock order everywhere: delivery row → issue lock → task space lock (`lockTaskSpaces`).
- **Linked issue** (any action but `deleted` / `transferred`): merge and apply; activity recorded with
  `data.source = 'github'` and the sender's login (actor = the mapped user or null); `publishTasksChanged`; follower
  notifications as for local edits. Labels never move a linked task to another project.
- **Unlinked issue:** `resolveIssueProject` (06B). If a project gets it, the connection's `auto_import` is `true` (not
  `null`), the issue is
  open and at least one assignee maps to someone who can open that project → create the task in **Backlog** with title,
  description, type, priority and those assignees, link it, set the snapshot, queue `comments_read`, notify the mapped
  assignees (`task_imported`). `opened`, `assigned`, `labeled` and `edited` all re-check this, so an issue that gets
  assigned or labeled later is imported then. Unassigned or unrouted issues are not imported (picker, 07C).
- **Issue no longer assigned to anyone in the project:** the task stays, assignees follow GitHub, the card shows
  "Unassigned on GitHub" (design's "unassigned" badge) when none of the issue's assignees map to the project.
- **`deleted`:** link `broken` (`deleted`), task kept, badge "Issue deleted".
- **`transferred`** (decided 2026-12-08; **supersedes design.md**, which said every transferred issue is broken):
  when `changes.new_repository` is connected to the task's project through an installation of the same workspace, the
  link follows the issue (repo, number, ids; the snapshot is kept, the task stays in its project, an activity row
  records it). Otherwise `broken` (`transferred`), with the broken-link badge. Either way the destination's `opened` delivery finds the issue already linked (by node id, or by
  repo + number) and never creates a second task.
- **`issue_comment`:** on a linked, active issue: created → a task comment (unless it is the echo of ours, below);
  edited → newest wins; deleted → soft-delete the task comment and mark the comment link `deleted`. On an unlinked
  issue: nothing.
- **Repository names** (06B follow-up): every delivery's `repository { id, full_name }` refreshes `repo_full_name` on
  connections and links with that id, so a rename shows up with the next event (07B's reconcile also refreshes them
  from `GET /installation/repositories`). Paths are always built from the stored name, and a 301 from GitHub means
  "moved" (below), never a network error.
- **Repository moved to another account** (06B follow-up): the repository id stays. When an `installation_repositories`
  `added` delivery lists a repository id whose connections in the **same workspace** belong to another installation and
  are `access_lost_at`, those connections (and their links' `installation_row_id`) move to the delivering installation
  and the marker clears, under both installation locks. Across workspaces nothing moves: the old connections stay
  "Access lost" and the project admin reconnects.
- **Paused links:** a link syncs only while its task's project has a connection of that repository that is not
  access-lost, Tasks is on, and the installation is linked and not suspended. Otherwise the task shows "Not syncing"
  with the reason; deliveries for it are recorded and ignored; nothing is lost, because the snapshot lets the first
  sweep after the pause merge both sides. Disconnecting a repository or an installation therefore pauses its links and
  changes nothing on GitHub (user decision); reconnecting resumes them.
- **Delivery pruning:** `tasks:github-deliveries-prune` (daily) deletes `github_webhook_delivery` rows older than 7
  days (GitHub redelivers for 3).

### Outbound (07B)

- **Every task or comment write on a linked task enqueues an op in the same transaction** (`issue_push` for field
  changes with `not_before = now + 3 s` for title / description, `now` otherwise; `comment_push` / `comment_delete`;
  `issue_close` on delete). After commit, a best-effort in-process kick runs due ops at once; the
  `tasks:github-sync` job (every minute) claims due ops with `for update skip locked` and a lease, so several instances
  never send one op twice.
- **Push = read, merge, write.** The worker takes the issue lock, reads the task and snapshot, releases the lock, reads
  the issue (ETag), merges (conflicts are recorded, not pushed), PATCHes only the changed fields (labels and assignees
  with the add / remove endpoints, never a full replace), then takes the lock again and sets the snapshot from GitHub's
  answer for the pushed fields only. **Known limitation:** GitHub has no conditional write on issues, so a GitHub edit
  in the ~1 s between our read and our PATCH is overwritten; the webhook for it then arrives with an older
  `updated_at` than ours and is skipped. Accepted: the window is small and the activity log shows both writes.
- **Echoes of comment creates:** before posting, the worker writes the `task_github_comment` row as `pending` with a
  nonce; an incoming `issue_comment.created` on that issue whose text equals a pending row's GitHub-form text adopts it
  (fills the id) instead of creating a comment; the HTTP answer then finds it adopted. Issue creates do the same with a
  `pending_create` link (adopted by `issues.opened` with the same repository and title), so an issue we create that is
  assigned to a member is never auto-imported as a second task. A `pending_create` with no adoption and no answer after
  10 minutes is resolved by the "since" sweep (adopt a matching issue) before it is ever retried.
- **Which token writes (security):**

  | Write                                                                                   | Token                                                                                          |
  | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
  | create issue from a task, field pushes                                                  | the acting user's (`op.actor_user_id`, the latest editor of a coalesced op), else installation |
  | comment create / edit                                                                   | the comment author's, else installation with the `**Name** (via Veerify):` prefix              |
  | comment delete, made internal, close on delete                                          | the acting user's, else installation                                                           |
  | label creation, all reads, reconcile, picker, import, feedback issues, legacy migration | installation, narrowed to the repository (`repositoryIds`)                                     |
  - User tokens come only from `auth.api.getAccessToken({ body: { providerId: 'github', userId } })` (it decrypts and
    refreshes; the HTTP endpoints stay disabled, 06C). None → installation token. A 401 with a user token → one retry
    with the installation token, no retry loop.
  - **Veerify's project access is the authority.** A user without write access on GitHub still syncs through the
    installation token (design: "anyone not connected acts through the installation token"); the user token only
    makes GitHub show who did it. The App has Issues read and write and nothing else.
  - Tokens never reach logs, op rows, errors or responses. `GithubApiError` gains `retryAfterMs` and `rateLimitReset`
    (from headers only).

- **Failures:**
  - network, 5xx, 403 / 429 rate limit: retry. `Retry-After` or `x-ratelimit-reset` when given; otherwise 60 s doubling
    to 15 minutes (design). Never dropped: after 8 attempts the op keeps retrying every 15 minutes and the task shows
    "Sync pending" with our error text.
  - 404 / 410 on the issue → the link goes through the reconcile check (deleted, transferred or access lost) instead of
    retrying; 301 → re-resolve the repository name, then retry once.
  - 422 (validation, for example a title over 256) → no retry; the task shows the error until the field is changed.
- **Quota guard:** `x-ratelimit-*` read on every response, kept per installation in process memory; below 10% left,
  background reads (reconcile, comment reads) for that installation stop until reset; user-triggered pushes and creates
  still go (design).
- **Create GitHub issue** (task page action and quick-create's "Also create GitHub issue"): picks among the project's
  active connections, defaulting to the last one the user picked in this project (`localStorage`). Posts title,
  GitHub-form description, assignees with GitHub accounts and the type / priority labels (created if missing). Needs a
  project task; refused when already linked (409).
- **Deleting a linked task:** the dialog says "This will close acme/web#142"; `issue_close` closes it, then the task is
  soft-deleted; the link is kept.
- **Internal toggle:** making a synced comment internal asks for confirmation and queues `comment_delete`; making an
  internal comment public queues `comment_push` (design).
- **`issue_labels` (for Stage 08B, decided 2026-12-08):** 07B adds `issue_labels` to the op kinds (coalesced per task
  like `issue_push`, through the same partial unique index) and a worker case that does nothing yet but complete the op,
  so Stage 08B only fills in the push. It is a separate kind, not a field of `issue_push`, because label pushes use the
  add / remove label endpoints with the mapping's names and fail differently (a renamed or deleted label) from field
  pushes. 07B's `issue_push` keeps handling the `type:*` / `priority:*` labels as planned.
- **Follow-up hook for one-way connections (07C, decided 2026-12-08):** 07B is built without `sync_direction`. 07C adds
  the check in two places: `enqueueSyncOp` enqueues no push kind (`issue_push`, `issue_close`, `comment_push`,
  `comment_delete`, `issue_labels`) for a link whose connection is `one_way`, and the worker re-checks at send time and
  completes such an op as skipped. Reads (`issue_read`, `comments_read`, `repo_read`) are unaffected. See Repository
  settings → Sync direction.

### Reconcile (07B, `tasks:github-reconcile`, every 10 minutes)

- Follows the design's "Efficient reads": per linked, active issue a `status` fingerprint (state, `updatedAt`,
  assignee ids, label names) and a `comments` fingerprint (`comments.totalCount`, newest comment `updatedAt` /
  `lastEditedAt`), read in **aliased GraphQL batches of 25 by node id** (`nodes(ids: …)`), up to 4 requests in parallel,
  with the installation token.
- Full read only on change: a different status fingerprint → `GET` the issue (ETag) → merge; a different comment
  fingerprint, or 30 minutes since the last full comment read on an issue active in the last 30 minutes → read all
  comments (paged, ETag) and merge per comment.
- Pace per issue (`next_read_at`): active in the last 30 minutes every sweep; open and quiet every 5 minutes; unreadable
  every 15 minutes; closed for more than 24 hours not polled (webhooks still apply). Read right away when a task page
  opens (single-flight, cached ~60 s, invalidated by our writes) and after our own writes.
- A `null` node → `GET` by repository and number: 404 → `broken` (`not_found` / `deleted`), 301 or a different
  repository → the transfer rule above.
- **"Since" sweep for missed deliveries:** per connected repository (with `auto_import` true; from 07C `assigned` or
  `all`, the latter only for issues created after `auto_import_set_at`; both directions),
  `GET /repos/{repo}/issues?state=open&since=<last sweep - 5 min>&sort=updated` (ETag) runs every unlinked issue
  through the same import rule as `opened` / `assigned`, and adopts `pending_create` links. This is what catches a missed `opened` or `assigned`.
- Ops that are past due are retried by the same job; renames are refreshed from `GET /installation/repositories` once
  per installation per sweep (ETag).
- **Access restored** (an `added` delivery, an unsuspend, a reconnected repository): its links get `next_read_at = now`
  and a full read, so both sides merge through the snapshot.

### Import picker (07C)

- `/tasks/github/import` (project page, Tasks section; registered in `DASHBOARD_PAGE` and `middleware/auth.global.ts`):
  open issues of the project's active connections, filters **Assigned to me** (the viewer's GitHub login), **Unassigned**
  and **All**, search, a repository filter, 50 per page with "Load more"; checkboxes and "Import to Backlog".
- Each row says what importing would do: importable; **Already a task** (link to it when the viewer can open it,
  otherwise "Linked in another project" with no name); **Belongs to another project** (another connection's label
  filter or default routes it there; disabled, no project name, so restricted projects do not leak). Unrouted issues
  are importable here (06 decision 4); "unrouted issues are not imported" applies to automatic import only.
- Import runs the same create-and-link code as auto-import, under the issue lock; a race with a webhook import ends
  with one task (unique constraint) and the second attempt reports "Already a task".
- Project members can import (any member can create tasks); listing uses the installation token.
- Opened from a repository row's **Import issues…** button with `?connection=<id>`: the repository filter starts on
  that connection. "Select all matching" and the page-by-page import are described under Repository settings below. Imported tasks get the
  connection's "Status for new tasks"; the button reads "Import" (not "Import to Backlog").

### Repository settings (07C, decided 2026-12-08, revised the same day)

**Connecting** asks nothing about importing (user decision): the connect dialog (multi-select, PR #160) only asks the
sharing confirmation for private or internal repositories. New connections start with `auto_import = 'off'` and
`sync_direction = 'two_way'`. PR #160 removes 07A's auto-import question and one-time banner; until 07C's migration the
connect route stores `false`.

**Each connected repository row** in Tasks settings → GitHub keeps its name, badges, Make default and Disconnect, loses
the inline auto-import toggle and label filter form, and gains two buttons:

- **Import issues…** (every project member; any member can import, picker rule above): opens the 07C picker
  (`/tasks/github/import?connection=<id>`) filtered to that repository. Besides the per-row checkboxes the picker gets
  **Select all matching**: it selects every importable issue matching the current filters and search (not only the
  loaded page), and "Import" then walks GitHub's pages server-side in batches (50 issues per request, one request per
  batch from the page, so a long import survives a slow GitHub and can be cancelled), showing a running count
  ("Imported 120 of about 340"). Issues that are already tasks or belong to another project are skipped and counted
  separately. It **never touches existing tasks** (no field updates, no re-linking); it only creates tasks for unlinked
  issues, with the connection's "Status for new tasks", under the issue lock like any import. "About" because the total
  is GitHub's search count, which can drift while importing; the final count is exact.
- **Settings**: a **modal** (`TaskGithubRepoSettings.vue`; a modal rather than an expandable row because there are
  enough settings, and 08B adds a long label list). Project admins edit; members see it read-only. Sections, in order:
  1. **Sync direction:** `Two-way` (default) or `One-way (GitHub → Veerify)`, stored in
     `github_repo_connection.sync_direction` (`two_way` | `one_way`, not null, default `two_way`).
     - One-way: GitHub changes keep updating linked tasks (fields, state, assignees, comments, and mapped labels in
       08B). Nothing is pushed: no field edits, comments, Done / reopen, deletes or labels. The enqueue and send-time
       checks are the 07B follow-up hook above.
     - **Merge in one-way:** remote wins whenever it changed from the snapshot (applied, snapshot = remote, never a
       conflict); local-only differences are never pushed.
     - **Task page of a one-way linked task:** the synced fields (title, description, type, priority, assignees, and
       mapped labels in 08B) are read-only with "Synced one-way from GitHub. Edit the issue on GitHub." Status stays
       editable (Backlog / Todo / In progress / Review are local anyway; Done does not close the issue). New comments
       stay in Veerify, marked "Not posted to GitHub (one-way sync)". See open questions A–B.
     - **"Create GitHub issue" (decided):** only into two-way connections. The repository choice in the task page
       action and in quick-create lists two-way connections only; with none, the action is disabled with "Only
       repositories synced two-way can get new issues". The same holds for the feedback mode `task_and_issue` (its
       repository must be two-way); `issue_only` works with either, since it only creates the issue and syncs its
       state back.
     - **Switching to one-way** (confirmation in the modal): pending push ops of the connection's links are deleted in
       the same transaction under the repository lock (an op already being sent completes as skipped at the send-time
       check); `pending` comment links whose push was dropped are deleted, so those comments are plain Veerify comments;
       `issue_create` ops already queued are kept (someone asked for that issue). Open conflicts stay and are resolved
       in the dialog without a push.
     - **Switching to two-way** (confirmation): every link of the connection gets an `issue_read` with GitHub winning
       for fields that differ, so edits made while one-way are not pushed by surprise; afterwards both sides sync
       again. The confirmation says so. Comments written while one-way are not posted. See open question C.
  2. **Create tasks from new issues:** `Off` (default) / `Assigned to project members` / `All issues`, stored in
     `github_repo_connection.auto_import`, widened from the nullable boolean to a **not-null enum** (`off` |
     `assigned` | `all`, default `off`). Works in both directions.
     - `assigned` is 07A's rule unchanged: an open, routed issue is imported the first time one of its assignees maps
       to someone who can open the project (`opened`, `assigned`, `labeled`, `edited` and the since sweep re-check it).
     - `all`: every open issue routed here is imported, assigned or not, but only issues **created after the setting
       was last switched to `all`** (`auto_import_set_at`, written whenever `auto_import` changes). Without that
       cut-off an `edited` or `labeled` delivery, or the since sweep, would import years-old issues one by one;
       existing issues are brought in on purpose through "Import issues…". Routing changes (a routing label added, a
       transfer in) count like `opened` for issues created after the cut-off.
     - **Linked tasks always keep syncing** (in the chosen direction), whatever this setting says. The modal says so
       under the choice: "Tasks already linked to an issue keep syncing. This only decides whether new issues become
       tasks."
     - API: `autoImport` on the PATCH route takes `'off' | 'assigned' | 'all'`; `true` / `false` are still accepted as
       `assigned` / `off` for one release (deprecated in the OpenAPI block), so scripts using personal keys keep
       working. The connect route no longer requires it (optional, default `off`).
     - Migration: a new text column is added with `yarn db:generate`, a `yarn db:generate --custom` migration copies
       the values (`true` → `assigned`, `false` / `null` → `off`) and sets `auto_import_set_at = now()`, then the old
       boolean is dropped by a third generated migration (the column ends up named `auto_import` again, values checked
       by zod and a `CHECK` constraint). Same pattern as 06C's `0092` custom check. `sync_direction` and
       `import_status` are plain generated columns with defaults.
  3. **Status for new tasks:** `Backlog` (default) or `Todo`, `github_repo_connection.import_status` (not null,
     default `backlog`). Every task created **from** an issue of this connection uses it: auto-import, the picker,
     "Select all matching" and the since sweep. It never moves existing tasks, and it does not apply to issues created
     from a task. Positions go to the end of that column, as 07A does for Backlog.
  4. **Labels** (Stage 08B, `stage-08-labels.md`): the GitHub label ↔ Tasks label mapping.
  5. **Routing label** (renamed from "Label filter"; same `label_filter` column, no data change): shown **only when
     two or more projects of the workspace use this repository** (`ConnectionDto.sharedRepository`, a boolean; the
     other projects are never named), last and visually separate from the label mapping, with the help text: "Issues
     with this GitHub label go to this project instead of the repository's default project. Only matters when several
     projects use this repository." A connection that already has a routing label is shown the field even when it is
     the only project left, so it can be cleared. The card's description is reworded to match.

- **API:** one PATCH route, `PATCH /api/tasks/projects/[projectId]/github/connections/[connectionId]` (project admins),
  takes any subset of `syncDirection`, `autoImport`, `importStatus`, `labelFilter`, `isDefault`, `confirmPrivate`; the
  DTO returns `syncDirection`, `autoImport`, `importStatus`, `sharedRepository`. Direction changes take the workspace
  repository lock (`repo-lock.ts`) like other connection writes.
- **Task DTO:** `github.syncDirection`, so the task page and card know a link is one-way (the card shows a small
  "One-way" marker in the GitHub badge tooltip, not a new badge).

### Feedback on the App (07C)

- **Per-project settings** (decided 2026-12-08) on `task_project_settings`: `feedback_github_mode`
  (`off` | `task_and_issue` | `issue_only`), `feedback_issue_connection_id` (a connection of this project; set null when
  it goes, which turns auto-create off with a warning in settings) and `feedback_auto_create` (bool). Shown in
  **Feedback settings → GitHub** (the existing tab, rebuilt on the App; project admins), which picks among the
  project's repository connections or connects one through the 06B service (asking nothing about importing, like
  Tasks settings; `task_and_issue` needs a two-way connection). "Task + GitHub issue" needs Tasks on (the option is disabled with a note otherwise); "GitHub issue
  only" works with Tasks off: 06B's connect check accepts a Tasks-off project for this, and routing still skips
  Tasks-off projects, so no task is ever imported there.
- **Manual action on a feedback post:** "Create task + issue" (design) in `task_and_issue` mode, "Create GitHub issue"
  in `issue_only` mode; either replaces the old "Create GitHub issue" once the project uses the App.
- **Auto-create:** a new feedback post in a project with `feedback_auto_create` and a connection, in the same
  transaction as the post:
  - `task_and_issue`: a Backlog task (title, body plus the "View feedback on Veerify" link the old integration added,
    created by the author when signed in) linked to the post (`task_feedback_link`), and an `issue_create` op for the
    task;
  - `issue_only`: a `feedback_github_issue` row (`pending_create`) and a `feedback_issue` op, which posts the same
    title and body.
  - The public request never calls GitHub (anti-goal: a GitHub outage must not break feedback), unlike the old
    integration's synchronous call. Issues are created with the installation token (the author is usually not a
    Veerify user). When the issue exists the post moves from `open` to `in_progress`, as before (decided).
  - Echo: the `issues.opened` for an issue-only create is adopted by its `pending_create` row (same repository and
    title). If it is also assigned to a project member it may still be auto-imported as a task (one task per issue
    holds); the import then links the feedback to that task too.
- **Precedence while both exist:** `feedback/index.post.ts` uses the App when the project's `feedback_github_mode` is
  not `off`; otherwise the old integration as today. Migrating a project switches the old row's `auto_create_issues`
  and `sync_enabled` off in the same transaction, so a post never creates two issues.
- **Issue closed → linked feedback completed: always** (decided 2026-12-08; no setting). An issue closed on GitHub sets
  every feedback post linked to it to `completed`, or `closed` for `not_planned` (like the old
  `resolveStatusFromCloseReason`), through the normal feedback status flow and its notifications:
  - `issue_only`: the `issues.closed` webhook on a `feedback_github_issue` (07C adds the handler; reconcile reads these
    links' state in the same fingerprint batches);
  - `task_and_issue`: the task closed **from GitHub** runs `completeLinkedFeedback` for the posts linked to it. A task
    marked Done in Veerify keeps the Done dialog's offer (it is not a GitHub close).
  - Posts already `completed` or `closed` are left alone. A reopened issue does not reopen feedback (the old
    integration did not either).
  - The old status-label write-back on close (`resolveStatusLabel`) is not ported (decided).
- **Feedback list and CSV:** the GitHub column reads `feedback_github_issue`, else `task_feedback_link` →
  `task_github_issue` (first linked issue), falling back to the old link until 07D.

### Legacy migration (07C) and removal (07D)

- **`migrateLegacyGithubIntegration(projectId)`** (service, idempotent, one transaction per project after the GitHub
  reads):
  1. find `owner/repo` among the repositories of the project's workspace installations (`GET /installation/repositories`,
     like 06B; installation token);
  2. connect it to the project if not connected (06B service; first connection becomes default; `auto_import` is `off`,
     `sync_direction` `two_way`), set `feedback_github_mode = 'issue_only'` (today's behaviour, decided
     2026-12-08), `feedback_issue_connection_id`, `feedback_auto_create = auto_create_issues`. `auto_sync_status` is
     not carried over: closing always completes linked feedback now;
  3. for every old `github_issue_link`: resolve the issue (GraphQL by repository + number, batches of 25) and write a
     `feedback_github_issue` row (`linked`, with its state); no tasks are created. An issue that is gone is reported,
     not invented;
  4. turn the old row's `auto_create_issues` / `sync_enabled` off and **clear its stored `access_token`** (an anti-goal
     says no plaintext GitHub tokens; the old integration stores them unencrypted).
  - Works with Tasks off ("issue only" does not need it); nothing switches Tasks on.
- **Runs:** automatically after an installation is linked or its repositories change (for that workspace's projects
  with an old row), from a "Move to the GitHub App" button in Feedback settings → GitHub (project admins), and from
  `yarn github:legacy-migrate` (all projects; prints the report). Nothing runs at deploy without an installation,
  because the App can only reach repositories a workspace admin installed it on.
- **Report** (`GET /api/workspace/github/legacy` for workspace admins, shown in Workspace settings → GitHub; the CLI
  reports every workspace): projects not migrated with the reason
  (`no_installation`, `repo_not_reachable`, `issue_missing` counts). Projects the App cannot reach are
  reported, never dropped (stage 06 inheritance).
- **07D removes** `github_integration`, the old `github_issue_link` (one migration), `/api/github/issues*`,
  `/api/github/webhook`, `/api/projects/[slug]/github*`, `/api/auth/callback/github/integration`,
  `server/utils/github-integration.ts`, `server/utils/github-webhook.ts` helpers no longer used, the old-integration
  parts of the Feedback settings GitHub tab and its "Move to the GitHub App" button (the App settings from 07C stay),
  the fallback reads, `GITHUB_CLIENT_*` (`.env.example`,
  `nuxt.config.ts`, docs) and tells deployments to delete the old OAuth app (`docs/github-app.md`). Rows left in the
  report when 07D migrates are listed in the migration's notice; the user decides before merge.

## Decisions made while building 07A (2026-12-08)

- **Feedback completed on a GitHub close ships in 07A** for posts linked to the task (`task_feedback_link`): the
  inbound handler already sees the task closed from GitHub (`completeFeedbackForGithubClose`, after commit, never
  throws). 07C adds the `feedback_github_issue` side.
- **`github_sync_op` is created in 07A** (all planned columns), since 07A queues `comments_read`.
- **Notifications (user decision):** `task_imported` and `task_sync_conflict` have their own preference, "GitHub sync"
  (`githubSync`, default on, Settings → Notifications → Tasks).
- **Assignees never conflict:** merged per person against one base, an add and a remove of the same person cannot
  both happen; the set merge applies both sides' changes. `assignees` stays a possible conflict field for 07B's
  resolve dialog only in name.
- **Unknown type / priority:** no `type:*` label (or several) leaves the type alone; no `priority:*` label is `none`,
  several leave it alone. At import a missing label snapshots the task's value, so nothing is pushed for it.
- **GitHub-only assignees** are shown from `task_github_issue.github_assignees` (the issue's assignees as last
  delivered).
- **Paused links ignore every delivery**, `deleted` and `transferred` too (07B's reconcile detects them later).
  A transfer whose destination issue already has a task (its `opened` came first) breaks the old link: one task per
  issue wins.
- **Comment echoes:** the adoption of a `pending` comment link by its text is in 07A's handler, so 07B only writes the
  pending rows. Synced comments keep GitHub's `created_at` / `updated_at`.
- **A moved repository's default** connection stays the default only when the delivering installation has none for
  that repository yet.
- **Activity from GitHub** has the mapped user as actor (else none) and `data.source = 'github'`, `data.login`; the
  activity list shows `login (GitHub)` without a mapped user.

## Review round 1 (Sol, 2026-12-08)

- **Private content (S1):** `github_repo_connection.repo_visibility` (from the picker, then every delivery) and
  `content_shared_at` / `content_shared_by_user_id`. Anything but a public repository syncs only after a project admin
  confirmed that its issue titles, bodies and comments become visible to everyone who can open the project (connect
  dialog, or the banner; `confirmPrivate`). Without it the connection imports nothing and its links are paused
  (`not_shared`): no updates, comments or notifications. Unknown visibility (06B connections) counts as not public.
- **Renames (S2)** only touch the delivering installation's connections and links.
- **Logging (S3):** a failed delivery logs its id, event, error name and Postgres code, never a message.
- **Late deliveries (S4, S5):** `github_issue_marker` remembers closes and deletes of unlinked issues, deletes of
  unseen comments, and the new address of an issue transferred away from its task; creates check them. Kept 7 days,
  pruned with the deliveries.
- **Equal `updated_at` (S6):** `task_github_issue.remote_state` holds the content last applied; the same content is a
  no-op, different content applies only when `changes.*.from` matches it, else an `issue_read` op is queued.
- **Feedback on close (S7, S8):** any accepted open → closed transition completes linked feedback (also when the task
  was Done already); the status change is written in the delivery's transaction and announced after commit.
- **Repository moves (S9)** lock every involved installation row, in id order, before touching connections.
- **Mentions (S10)** compare with `@login` case-folded.

## Review round 2 (Sol, 2026-12-08)

- **Consent races (S1):** a delivery that says private or internal needs the confirmation whatever the connection
  stored; the sharing check reads the connections `for share`, so it waits for a concurrent visibility change.
- **One pool connection per delivery (S11):** every query while handling a delivery runs on its transaction (routing,
  task settings, task keys, feedback statuses take an `executor`); tested with `PG_POOL_MAX=1`.
- **Old addresses (S12):** a delivery for an issue whose link is at another repository / number (it moved and kept its
  node id) is ignored.
- **Lock order (S13):** repository metadata rows, then issue locks, then the task space, transfers included.
- **Realtime (S14):** `tasks.changed` also when only the GitHub side shown on a task changes (GitHub-only assignees,
  repository name, visibility pausing links).
- **Reservations (S4)** of transferred issues last as long as the task's broken link (`source_link_id`, cascade); a
  comment deleted before its issue is imported leaves a marker (S5); issue states compare field by field (S6);
  notification failures log name, code and type only (S3).

## Review round 3 (Sol, 2026-12-08)

- **Visibility is one-way from webhooks (S1, S15):** a delivery may only make a connection more restrictive (public or
  unknown → private / internal), on every workspace connection of the repository it concerns, a transfer's
  destination under any installation included. A delivery saying public never unlocks: a stored private, internal or
  unknown connection gets a `repo_read` op (`github_sync_op.connection_id`) for 07B's worker, which reads the
  repository with the installation token. Public again only from that read, the picker's listing or an admin's
  confirmation.
- **Lock order (S13):** every delivery first locks the workspace's connections of its repositories (destination
  included), in row id order, then issue locks, then the task space.
- **Transfers (S12):** a link that follows a transfer reserves the old address (repo + number + old node id), tied to
  the link, so a late import-eligible delivery from there creates nothing.
- **Realtime (S14)** compares GitHub-only assignees on every shown field (avatar included).

## Review round 4 (Sol, 2026-12-08)

- **Added repositories (S16):** an `installation_repositories` `added` applies the one-way visibility rule to every
  workspace connection of the repository, an older installation's still-active one included.
- **Installation rows first (S17):** issue and comment deliveries lock the delivering installation and every other
  installation of the workspace connected to the repositories involved, `for share` in row id order, before any
  connection row (connection writes lock installation, then connection).

## Review round 5 (Sol, 2026-12-08; user decision: one structural lock)

- **One lock per workspace repository** (`server/services/github/repo-lock.ts`): `pg_advisory_xact_lock` on
  `github-repo:<organization id>:<repository id>`, taken first (before installation, connection and issue locks), in
  ascending repository id order, by every path that reads and then writes a repository's connections, visibility or
  links: issue and comment deliveries (a transfer's source and destination), `installation` and
  `installation_repositories` deliveries (every repository of the installation and of the payload), the picker's
  connect / edit / disconnect / sharing confirmation, and linking or unlinking an installation. Decisions use only what
  is read under it; the per-row locks stay after it.
- **Connect re-checks visibility under that lock (S19):** the most restrictive visibility any workspace connection
  recorded wins over GitHub's listing, so a repository a webhook recorded private needs the sharing confirmation.

## Follow-ups (declined in review, 2026-12-08)

To fix in 07B (where the reconcile can also repair what was left behind); 07A ships with them (user decision,
2026-12-08):

- **Installation identity and repository set read before locking (S20):** `installation_repositories` `added`, relink
  and unlink find the installation and its repositories before taking the workspace repository locks and do not read
  them again under the locks, so a connection created concurrently for another repository can be missed.
- **Unlink / installation delete and issue links (S21):** they lock only the repositories the installation has
  connections for; a repository that only has issue links left through it (no connection) is not locked while those
  link rows change (`installation_row_id` set null).
- **Cross-workspace rename vs `findLink` (S13, final check):** a rename refresh through another workspace's
  installation and a delivery's `findLink` can take link rows in different orders.
- **Relink vs connect of a new repository (S17, final check):** relink locks membership and the installation state
  before the installation row, a picker connect locks the installation row then project membership; the two can
  wait on each other for a new repository.
- **Transfer vs repository move test (S23):** the round-5 race test does not exercise the adoption of moved
  connections (no stranded connection); cover it when 07B touches the move path.

- **GitHub-only assignee display with an equal `updated_at` (S18, round 4):** a login or avatar change of a
  GitHub-only assignee delivered with the same `updated_at` as the state applied is a no-op (same issue state), so the
  task does not show it until the next change. Display only; rare.

- **Repository move ordering (S9, round 2):** when the source installation's `removed` commits after the destination's
  `added`, the connection stays with the old installation and "Access lost". Rare; 07B's reconcile (which lists
  `GET /installation/repositories` per installation) should move it.
- **Mentions in double-backtick / tilde code (S10, round 2):** case-folding for comparison skips only single-backtick
  spans and triple-backtick fences; a `@login` inside ` `` ` or `~~~` code is still case-folded. Rare.

## Later (not planned in detail)

- **Pull request linking and automation:** "Fixes VEER-123" (or the task key) in a PR title, branch or body links the
  PR to the task; opening, merging and closing it can move the task (for example Review on open, Done on merge). Needs
  the App's Pull requests read permission and a `pull_request` webhook; an own stage after 08B.
- **Images from GitHub:** copy images in issue bodies and comments (GitHub's `user-attachments` URLs need the
  installation's access for private repositories) into Veerify storage, so they render for project members who cannot
  see the repository. Same later stage or its own.

## Decisions on the open questions (2026-12-08)

1. **Auto-sent feedback — decided: selectable per project**, "task + GitHub issue" or "GitHub issue only"
   (`feedback_github_mode`). The migration carries existing projects over as "issue only", matching today's behaviour.
2. **Issue closed → linked feedback completed — decided: always**, no per-project setting.
3. **Issue transferred to another repository — decided:** follow it when the new repository is connected to the same
   project; otherwise the broken-link badge. Supersedes design.md ("a deleted or transferred issue keeps its task, with
   a broken link badge"), which still holds for deleted issues.
4. **Mirror In progress / Review to GitHub — decided: no.** Only open / closed syncs.
5. **Type — decided: `type:*` labels** in v1, not GitHub's native issue types.
6. **Feedback status when an issue is auto-created — decided:** `open` → `in_progress` once the issue exists.
7. **The old status label added on close — decided: dropped.**
8. **`auto_import` — decided: a per-connection setting chosen explicitly** when a repository is connected (no silent
   default); existing 06B connections get a one-time banner to choose. **Superseded by 12.**
9. **When 07D merges — decided:** when the production legacy report is empty, or the user accepts the rows it lists.
10. **Repository settings — decided:** per connected repository (07C) "Import issues…" (the picker filtered to the
    repository, with "Select all matching"; never touches existing tasks) and a Settings modal with "Create tasks from
    new issues" (Off / Assigned to project members / All issues), "Status for new tasks" (Backlog default, or Todo), the
    label mapping (Stage 08B) and the routing label (renamed from "Label filter", with help text, shown only when two or
    more projects use the repository). Linked tasks always keep syncing whatever the new-issues setting says, and the
    modal says so.
11. **Labels — decided:** Tasks labels per project (Stage 08A) and a two-way GitHub label mapping per connection
    (Stage 08B, after 07B and 08A); 07B reserves the `issue_labels` op kind for it. See
    [stage-08-labels.md](stage-08-labels.md).
12. **Importing is set per repository after connecting — decided (2026-12-08, later):** connecting asks nothing about
    importing; new connections start with import off (PR #160 removes the question and the banner). Each repository
    row has "Import issues…" and a Settings modal, which adds **Sync direction**: Two-way (default) or One-way (GitHub
    → Veerify; nothing is pushed). "Create GitHub issue" only targets two-way repositories (recommended and recorded).

## Open questions on one-way sync (recommendations, 2026-12-08)

A. **Local edits on a one-way linked task:** recommended **read-only synced fields** (title, description, type,
priority, assignees, mapped labels) with a note to edit on GitHub, status editable. The alternative, editable fields
that GitHub overwrites on its next change, lets edits vanish later, which design.md rules out.
B. **Comments on a one-way linked task:** recommended **allowed, kept in Veerify** with a "Not posted to GitHub" marker,
like internal comments. Blocking them would stop the team discussing synced work in Veerify.
C. **Pending pushes and divergence when switching direction:** recommended as planned: to one-way, **drop queued pushes
for that connection** (an op in flight completes as skipped; queued `issue_create` kept; dropped pending comments
stay local); to two-way, **GitHub wins** once through an `issue_read` per link, so nothing written while one-way is
pushed by surprise. Both switches confirm in the modal with that wording.
D. **Open conflicts when switching to one-way:** recommended **kept**, resolved in the dialog with "Use GitHub" or "Keep
Veerify's (not sent to GitHub)". Clearing them automatically would drop a local edit without anyone choosing.
E. **Feedback "task + GitHub issue" on a one-way repository:** recommended **refused** (the mode needs a two-way
connection; settings explain why), since it creates issues from tasks. "Issue only" works with either direction.

## Global Constraints

- `createError()` with `createErrorResponse(code, msg)` for every server error; `createSuccessResponse(data)` for
  success; GitHub outages as 502 `GITHUB_UNAVAILABLE` (06B); new codes only when a client branches on them
  (`TASK_ALREADY_LINKED`, 409).
- Every route file has an `@openapi` block (tags `[Tasks]` / `[GitHub]`), then `yarn openapi:generate`;
  `yarn openapi:check` passes.
- Schema only via `yarn db:generate`, then `yarn db:migrate`. Never hand-edit SQL.
- No token, key, secret or GitHub response body in logs, errors, op rows, responses or the database (better-auth's
  encrypted account tokens excepted). Issue and comment text from GitHub is untrusted: rendered through the existing
  sanitizing markdown renderer, never as HTML.
- Internal comments and personal tasks never reach GitHub; tested at the push boundary, not only in the UI.
- The tasks module's GitHub failures never fail a feedback, inbox or auth request.
- Tests never contact github.com: `fetch` is mocked in vitest; Playwright uses the local fake GitHub API.
- Options API only, `<Skeleton>` while loading, `components/ui` untouched, every UI workflow in Playwright.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. One task per issue under concurrent webhooks, picker imports, reconcile and our own issue creates (unique
   constraints, the issue lock, pending-create adoption) → integration tests in 07A Task 3, 07B Task 2, 07C Task 1.
2. No edit is silently lost: the three-way merge, stale `updated_at` deliveries skipped, conflicts recorded on both
   sides → unit tests on `merge.ts`, integration tests in 07A Task 3 and 07B Task 3.
3. Echoes of our writes change nothing and notify no one → integration tests in 07B Task 2.
4. Internal comments never leave, in every path (create, edit, toggle, reconcile) → 07B Task 2.
5. Writes use the acting user's token or the installation token as tabled, read through `auth.api`, never logged →
   07B Task 1.
6. The feedback auto-create never runs twice for one post (App vs old integration), each mode creates exactly one
   issue, and the old integration keeps working until a project is migrated → 07C Tasks 2 and 3.

---

# Part 07A — inbound sync (this PR)

### Task 1: Schema

**Files:** `server/database/schema/github.ts`, `server/database/schema/tasks.ts` (`conflict`), migration(s) from
`yarn db:generate`; test `tests/integration/github-schema.test.ts`.

- [x] 07A is based on 06C (96c9bd5), which has 06B's default unique per installation + repository and the
      installation-scoped `resolveIssueProject`; 07A does not change that index or the resolver's signature.
- [ ] Tests: unique `(repo_id, issue_number)` and `issue_node_id`; one link per task; `auto_import` is `null` on
      existing connections after the migration.
- [ ] Implement `task_github_issue`, `task_github_comment`, `task.conflict`, `github_repo_connection.auto_import`
      (nullable, no default); commit `feat(github): issue and comment links with a sync snapshot`.

### Task 2: Mapping and merge

**Files:** `server/services/github/mapping.ts` (`issueToFields`, `taskToIssueFields`, `toGithubMarkdown`,
`fromGithubMarkdown`, `labelsFor`, `typeFromLabels`, `priorityFromLabels`, `viaVeerifyPrefix`),
`server/services/github/merge.ts` (`mergeIssue(local, remote, base)` → `{ applyLocal, push, snapshot, conflicts }`,
`mergeAssignees`, `mergeComment`); tests `tests/github-mapping.test.ts`, `tests/github-merge.test.ts`.

- [ ] Tests: every row of the mapping table both ways; mentions to `@login` and back, unknown logins stay text, a
      plain-name mention compares equal; closed with each `state_reason` → Done, reopen → Todo; one / none / two
      `type:*` labels; merge cases (only remote, only local, both same, both different, assignee sets incl. add vs
      remove); the via-Veerify prefix round trip.
- [ ] Implement; commit `feat(github): map tasks to issues and merge both sides against the snapshot`.

### Task 3: Issue webhooks

**Files:** `server/services/github/sync-inbound.ts` (`applyIssueEvent`, `importIssue`, `applyIssueState`),
`server/services/github/issue-lock.ts`, `server/services/github/webhooks.ts` (dispatch, `HANDLED_EVENTS`),
`server/services/tasks/transfer.ts` (`taskHasGithubLink`), `server/utils/notifications.ts` (`task_imported`,
`task_sync_conflict` types and preference keys); tests `tests/integration/github-sync-inbound.test.ts`.

- [ ] Integration (signed deliveries through the route, fake GitHub not called):
  - `opened` assigned to a connected member → one Backlog task with type, priority, assignees, link, snapshot,
    `comments_read` queued, `task_imported` notification; unassigned, unrouted, `auto_import` `false`, `auto_import`
    not chosen yet (`null`), Tasks off, access lost → nothing; `assigned` / `labeled` later → imported then;
  - the same issue delivered twice (two delivery ids) concurrently → one task;
  - `edited` / `closed` / `reopened` / `assigned` / `unassigned` / `labeled` on a linked issue update the task, record
    activity with `source: github` and notify followers; a stale `updated_at` is skipped; a local edit plus a remote
    edit of the same field → conflict, other fields applied;
  - `deleted` → broken; `transferred` to a repository connected to the same project → the link follows, its `opened`
    creates nothing; to a repository connected only to another project, or not connected → broken;
  - an event from another workspace's installation never touches the link; a paused link ignores events;
  - rename refresh; a repository moving between two installations of one workspace moves its connections;
  - a linked task cannot move to personal space.
- [ ] Implement; commit `feat(github): issues on connected repositories become and update tasks`.

### Task 4: Comment webhooks

**Files:** `server/services/github/sync-inbound.ts` (`applyCommentEvent`); tests extend
`tests/integration/github-sync-inbound.test.ts`.

- [ ] Tests: created → comment with the mapped user or `github_author`, never internal, mentions of members notify;
      edited newest wins; deleted → soft-deleted; PR comments ignored; comments on unlinked issues ignored.
- [ ] Implement; commit `feat(github): issue comments sync into task comments`.

### Task 5: GitHub state in the task API and UI, pruning

**Files:** `server/services/tasks/tasks.ts` (`TaskDto.github`: repo, number, URL, state, `syncState`, badges, GitHub-only
assignees), `components/tasks/TaskCard.vue`, `pages/tasks/[key].vue` (issue link and sync state section),
`components/tasks/TaskGithubRepos.vue` (the auto-import question in the connect dialog, the one-time banner for
connections still `null`, the per-connection control), `server/api/tasks/projects/[projectId]/github/connections/index.post.ts`
(`autoImport` required) and `[connectionId].patch.ts` (`autoImport`), `server/services/scheduler/tasks/github-deliveries-prune.ts`;
tests `tests/integration/github-task-dto.test.ts`, `tests/integration/github-repos.test.ts` (extended),
`tests/e2e/tasks-github-sync.spec.ts`.

- [ ] Integration: connecting without `autoImport` is 400; with Yes / No stores it; only project admins change it;
      the connections list returns `autoImport: null` for unanswered ones.
- [ ] Playwright (fake GitHub + signed webhooks): an issue opened and assigned to the signed-in member appears on the
      board with its issue number; closing it on GitHub moves the card to Done; a deleted issue shows "Issue deleted";
      the task page links to the issue; a paused link shows "Not syncing"; connecting a repository cannot be submitted
      until Yes or No is picked for auto-import; a seeded 06B connection shows the banner to an admin, answering it
      hides the banner and an issue is imported (Yes) or not (No); a member sees the choice read-only and no banner.
- [ ] Gates: `yarn typecheck`, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, unit,
      GitHub and tasks integration tests, `tests/e2e/tasks-github*.spec.ts` and `tests/e2e/tasks.spec.ts` with
      `--workers=2`.

# Part 07B — outbound sync, conflicts and reconcile (`agent/TASKS-07B-push`, stacked on 07A)

### Task 1: Outbox, worker, tokens and limits

**Files:** `server/database/schema/github.ts` (`github_sync_op`), `server/services/github/outbox.ts` (`enqueueSyncOp`,
`claimDueOps`, `kickSyncOps`), `server/services/github/actor-token.ts` (`tokenFor(actor, installationRowId, repoId)`
via `auth.api.getAccessToken`), `server/services/github/quota.ts`, `server/services/github/http.ts`
(`retryAfterMs`, `rateLimitReset`, `etag` cache, manual redirects for 301), `server/services/github/graphql.ts`,
`server/services/scheduler/tasks/github-sync.ts`; tests `tests/github-quota.test.ts`,
`tests/integration/github-outbox.test.ts`.

- [ ] Tests: ops coalesce per task / comment; two workers never claim one op; backoff 60 s → 15 min, `Retry-After`
      honoured, never dropped; 422 stops retrying with an error; the user token is used when present, the
      installation token otherwise and after a 401; no token in op rows or logs (spy on the logger); quota below 10%
      stops background reads but not pushes.
- [ ] Implement; commit `feat(github): a sync outbox with retries, rate limits and the right token per write`.

### Task 2: Pushes

**Files:** `server/services/github/sync-outbound.ts` (`pushIssue`, `createIssueForTask`, `pushComment`,
`deleteComment`, `closeIssueForDeletedTask`), hooks in `server/services/tasks/tasks.ts`, `comments.ts`,
`transfer.ts`; routes `server/api/tasks/projects/[projectId]/[taskRef]/github/issue.post.ts`; tests
`tests/integration/github-sync-outbound.test.ts`.

- [ ] Tests: a title edit is pushed once after the debounce; status Done closes and leaving Done reopens; type and
      priority swap only our labels and create missing ones; assignees add / remove only the difference and keep
      GitHub-only assignees; a create posts the issue and its echo `opened` is adopted (no second task, no
      notification); comment create / edit / delete, the via-Veerify prefix without a user token, the pending comment
      adopted by its echo; an internal comment is never sent; making one internal deletes it; delete closes the issue
      and keeps the link; personal tasks enqueue nothing; quick-create with "Also create GitHub issue".
- [ ] Implement; `yarn openapi:generate`; commit `feat(github): task and comment changes reach the issue`.

### Task 3: Conflicts

**Files:** `server/services/github/conflicts.ts` (`recordConflict`, `resolveConflict`), route
`…/[taskRef]/github/conflict.post.ts`, `components/tasks/TaskConflictDialog.vue`, `pages/tasks/[key].vue`; tests
`tests/integration/github-conflicts.test.ts`, `tests/e2e/tasks-github-conflict.spec.ts`.

- [ ] Tests: a conflict notifies assignees once per field; resolving with each choice writes the task and pushes; a
      new remote value while open updates the dialog's GitHub side; resolving needs task edit rights.
- [ ] Playwright: the badge on the card, the dialog, choosing GitHub's title updates the task and the fake issue.

### Task 4: Reconcile

**Files:** `server/services/github/reconcile.ts` (`fingerprintBatch`, `reconcileSweep`, `sinceSweep`),
`server/services/scheduler/tasks/github-reconcile.ts`, a read-on-open hook in the task GET route; tests
`tests/github-reconcile.test.ts`, `tests/integration/github-reconcile.test.ts`.

- [ ] Tests: unchanged fingerprints cause no full read and no write; a missed `edited` is applied; a missed `opened`
      assigned to a member is imported by the since sweep; batches of 25 and one failing alias only affect its issue;
      pacing per issue; a 304 reuses the stored body; a deleted / transferred issue is detected; access restored → a
      full read merges both sides; a stuck `pending_create` is adopted, not created twice.
- [ ] Gates as in 07A, plus `tests/e2e/tasks-github-conflict.spec.ts`.

# Part 07C — repository settings, import picker and feedback on the App (`agent/TASKS-07C-import-feedback`, stacked on 07B)

### Task 0: Repository settings modal, sync direction and per-repository import

**Files:** `server/database/schema/github.ts` (`auto_import` as an enum, `auto_import_set_at`, `import_status`,
`sync_direction`), migrations (generated, one `--custom` for the value copy), `server/services/github/repos.ts`
(`parseAutoImport`, `updateConnection` incl. direction switches, `ConnectionDto.syncDirection` / `autoImport` enum /
`importStatus` / `sharedRepository`), `server/services/github/outbox.ts` (`enqueueSyncOp` skips push kinds for
one-way links; `dropPushOpsForConnection`), `server/services/github/sync-outbound.ts` (send-time direction check,
completes as skipped; "Create GitHub issue" refuses one-way connections with 409 `ONE_WAY_SYNC`),
`server/services/github/merge.ts` (`mergeIssue(..., { direction })`: remote wins, no conflicts in one-way),
`server/services/github/sync-inbound.ts` (import rule per mode, the `all` cut-off, `import_status`),
`server/services/tasks/tasks.ts` (`github.syncDirection`; refuse edits of synced fields on one-way linked tasks, 409
`ONE_WAY_SYNC`), the connect and PATCH routes (OpenAPI), `components/tasks/TaskGithubRepos.vue` (row → Import
issues… and Settings buttons; no import question, no banner), `components/tasks/TaskGithubRepoSettings.vue` (the
modal), `pages/tasks/[key].vue` / `TaskMeta.vue` / `TaskComments.vue` (read-only fields and "Not posted to GitHub"),
`TaskQuickCreateDialog.vue` (two-way repositories only); tests `tests/integration/github-repos.test.ts`,
`tests/integration/github-sync-inbound.test.ts`, `tests/integration/github-sync-outbound.test.ts` (extended),
`tests/github-merge.test.ts`, `tests/e2e/tasks-github-repo-settings.spec.ts`.

- [ ] Integration:
  - connecting without `autoImport` stores `off` and `two_way`; the migration maps `true` / `false` / `null` to
    `assigned` / `off` / `off`; `true` / `false` still accepted on PATCH;
  - `all` imports an unassigned issue opened after the switch and not an older one that gets `edited` or `labeled`;
    `assigned` behaves as in 07A; `off` imports nothing while a linked issue still syncs; `import_status` `todo`
    puts imported tasks in Todo (auto-import, picker);
  - one-way: a GitHub edit updates the task; a task edit of a synced field is 409; status changes and new comments
    enqueue nothing; Done does not close the issue; a remote change wins over a local-only difference with no
    conflict; "Create GitHub issue" into a one-way connection is 409 and quick-create lists only two-way ones;
  - switching to one-way deletes queued push ops (keeps `issue_create`), an op claimed before the switch completes as
    skipped at send time; switching to two-way queues `issue_read` per link and GitHub's values win; nothing is
    pushed for edits made while one-way;
  - `sharedRepository` is true only with a second project's connection of the same repository in the workspace;
    members cannot PATCH.
- [ ] Playwright: connecting asks only the sharing question; a repository row's Import issues… opens the picker
      filtered to it; an admin opens Settings, picks "All issues" and Todo, an issue opened on the fake GitHub appears in
      Todo unassigned; switching to One-way (confirmed) makes the task page's title read-only and a new comment shows
      "Not posted to GitHub" while the fake issue is unchanged; the routing label section is hidden with one project and
      shown (with the help text) after a second project connects the repository; a member sees the modal read-only.

### Task 1: Pick-and-import

**Files:** `server/services/github/picker.ts`, routes `server/api/tasks/projects/[projectId]/github/issues.get.ts`,
`issues/import.post.ts`, `pages/tasks/github/import.vue`, `components/tasks/TaskGithubImport.vue`, `nuxt.config.ts`,
`middleware/auth.global.ts`, `lib/sidebar-nav.ts` (entry under Tasks when the project has connections); tests
`tests/integration/github-picker.test.ts`, `tests/e2e/tasks-github-import.spec.ts`.

- [ ] Tests: filters (me / unassigned / all), already linked and routed elsewhere marked without project names,
      unrouted importable, import is idempotent under a concurrent webhook, non-members refused.
- [ ] Tests: `connection` query filters to one repository; "Select all matching" imports page by page, counts
      created / skipped, can be cancelled between batches, and never updates an existing task.
- [ ] Playwright: open the picker, filter "Unassigned", import two issues, they appear in Backlog and leave the list;
      from a repository row's Import issues…, "Select all matching" imports 60 fake issues over two batches with a running count.

### Task 2: Feedback → GitHub on the App (task + issue, or issue only)

**Files:** `server/database/schema/tasks.ts` (feedback settings), `server/database/schema/github.ts`
(`feedback_github_issue`), `server/services/tasks/settings.ts`, `server/services/github/feedback-issues.ts`,
`server/services/github/repos.ts` (connect allowed for a Tasks-off project from Feedback settings),
`server/services/github/webhooks.ts` / `sync-inbound.ts` (`issues` events on `feedback_github_issue`; completing
feedback when a linked task is closed from GitHub), `reconcile.ts` (state of feedback issue links),
`server/api/feedback/index.post.ts`, a "Create task + issue" / "Create GitHub issue" route on feedback,
`components/feedback/settings/FeedbackSettingsGithub.vue` (mode, repository, auto-create), the feedback list / CSV
queries; tests `tests/integration/github-feedback-issues.test.ts`, `tests/e2e/feedback-github-app.spec.ts`.

- [ ] Integration:
  - `task_and_issue` auto-create makes one task + one issue (installation token, feedback link in the body);
    `issue_only` makes one `feedback_github_issue` + one issue and no task; in both the post goes to `in_progress`;
  - GitHub down → the post is created, the op retries; a project still on the old integration keeps using it; never
    both;
  - the manual action per mode; `task_and_issue` refused (disabled) with Tasks off, `issue_only` works with Tasks off;
  - closed on GitHub → linked feedback `completed` (`not_planned` → `closed`) in both modes, always, with the usual
    notifications; already completed posts untouched; reopened changes nothing; a task marked Done in Veerify only
    offers it;
  - an issue-only issue's `opened` echo is adopted; if it is assigned to a member and imported, the feedback is linked
    to the new task;
  - list and CSV show the issue from either link.
- [ ] Playwright: an admin picks "GitHub issue only" and a repository in Feedback settings → GitHub; a public post
      creates an issue in the fake GitHub; closing it there (signed webhook) shows the post as completed; switching to
      "Task + GitHub issue" makes the next post appear as a Backlog task.

### Task 3: Legacy migration and report

**Files:** `server/services/github/legacy-migration.ts`, `scripts/github-legacy-migrate.ts` (+ `package.json`
script), `server/api/workspace/github/legacy.get.ts`, a migrate route for project admins, the button in
`components/feedback/settings/FeedbackSettingsGithub.vue`, the hook after installation link / repository changes;
tests `tests/integration/github-legacy-migration.test.ts`.

- [ ] Tests: a reachable repository becomes a connection (`auto_import` `off`) with mode `issue_only` and
      auto-create carried over; old links become `feedback_github_issue` rows with their state and no tasks; a Tasks-off
      project migrates too; a missing issue is reported; unreachable repositories are reported and left working on the
      old integration; rerunning changes nothing; the old token is cleared; the old row stops auto-creating.
- [ ] Gates as in 07A plus the new specs; `docs/github-app.md` gains "Moving from the old GitHub integration".

# Part 07D — remove the old integration (`agent/TASKS-07D-legacy-removal`, stacked on 07C)

### Task 1: Remove

**Files:** everything listed under "07D removes", `server/database/schema/feedback.ts` (+ migration dropping both
tables), `.env.example`, `nuxt.config.ts`, `docs/github-app.md`, `README.md`, `TODO.md`; tests removed with their code
(`tests/github-integration.test.ts`, `tests/github-webhook-utils.test.ts`) and a check that the feedback list, CSV and
settings still render.

- [ ] `grep -r "GITHUB_CLIENT_\|githubIntegration\|github_integration"` finds only the migration history.
- [ ] Gates as in 07A; deploy note: delete the old OAuth app and its `GITHUB_CLIENT_*` secrets.
