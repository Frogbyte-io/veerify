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
    page; the per-connection auto-import switch (off when connecting; see the 2026-12-08 revision below);
    `taskHasGithubLink` made real; delivery pruning.
- **07B — outbound sync and conflicts** (`agent/TASKS-07B-push`, stacked on 07A):
  - `github_sync_op` (a Postgres outbox) and its worker: field pushes, comment create / edit / delete, close on
    delete, with the acting user's token or the installation token, retries, backoff and the quota guard; the queued
    reads (`issue_read`, `comments_read`, `repo_read`);
  - "Create GitHub issue" from a task (task page and quick-create);
  - conflict notification and the resolve dialog.
- **07B2 — reconcile and installation hardening** (`agent/TASKS-07B2-reconcile`, stacked on 07B; split off at the
  ~3000-line budget, decided 2026-12-08):
  - the `tasks:github-reconcile` job (fingerprints, aliased GraphQL batches, pacing, ETags) and the "since" sweep
    that catches missed `opened` / `assigned` deliveries;
  - the 07A follow-ups S20, S21, S13, S17, S23 and S9 (installation lifecycle under the repository locks).
- **07C — import picker and feedback on the App** (`agent/TASKS-07C-import-feedback` from `main`, and **07C2**
  `agent/TASKS-07C2-feedback-app` stacked on it for the feedback and legacy parts; split 2026-12-09, see "Changes
  before building 07C"):
  - the Repository settings dialog (auto-import, sync direction, defaults for imported issues, routing) and the
    pick-and-import page (07C);
  - feedback → GitHub on the App: a per-project choice of **task + GitHub issue** or **GitHub issue only**
    (`feedback_github_issue` for the latter), the manual action and auto-create; an issue closed on GitHub always
    completes its linked feedback;
  - the legacy migration: old `github_integration` settings and feedback ↔ issue links onto the App as "issue only",
    with a report;
  - the feedback list and CSV read issue links through tasks and `feedback_github_issue`.
- **07D — remove the old integration** (`agent/TASKS-07D-legacy-removal`, stacked on 07C2 or later `main`; merged only when the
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
- **`github_repo_connection.auto_import`** (bool, **nullable, no default**; decided 2026-12-08): `null` means no answer
  and counts as off. The connect route requires `autoImport` (zod, 400 without it). **Revised 2026-12-08 (user feedback
  on #160):** the connect dialog no longer asks; Tasks settings connects with `autoImport: false`, and project admins
  turn it on per repository afterwards (the Yes / No switch on each repository row in Tasks settings → repositories).
  Existing 06B connections stay `null` and show as off with no auto-import banner; they may still need the separate
  sharing confirmation. Members see the choice read-only. Per-repository settings (sync direction, new-issue import,
  Import issues) move into a settings modal in 07C.
- **Default per installation + repository: not in 07A.** 06B (#146) makes the default unique per
  `(installation_row_id, repo_id)`, and `resolveIssueProject(installationId, repoId, labels)` routes only among the
  delivering installation's connections. 07A builds on both unchanged.
- **`feedback_github_issue`** (07C, decided 2026-12-08): the "GitHub issue only" link, feedback ↔ issue without a task:
  `id`, `feedback_id` (unique, cascade), `connection_id` (set null), `installation_row_id` (set null), `repo_id`,
  `repo_full_name`, `issue_number`, `issue_id`, `issue_node_id` (unique), `state` (`pending_create` | `linked` |
  `broken`), `issue_open`, `issue_state_reason`, `remote_updated_at`, timestamps. Unique `(repo_id, issue_number)`.
  It syncs only the issue's open / closed state back to the feedback; title and body are not synced afterwards.
- **`github_sync_op`** (table in 07A, which queues only reads: `comments_read`, `issue_read` and `repo_read`; worker and the other kinds in 07B; the outbox; Postgres, like `support_outbound_delivery`): `id`, `kind`
  (`issue_create`, `issue_push`, `issue_close`, `comment_push`, `comment_delete`, `issue_read`, `comments_read`,
  `feedback_issue`, `repo_read`), `task_id?`, `feedback_id?` (for `feedback_issue`, which has no task), `task_comment_id?`,
  `connection_id?` (for `repo_read`: the connection whose repository visibility is read again), `github_comment_id?` (for deletes after the comment row is gone),
  `actor_user_id?`, `not_before`, `attempts`, `last_error` (our message, never GitHub's body), `locked_until`,
  timestamps. Unique `(kind, task_id, feedback_id, task_comment_id, connection_id)` (nulls as `''`) while pending, so a burst of edits is one
  row: the worker pushes whatever differs **at send time**, never a queued payload.
- Added by the review rounds below (listed here so the schema is in one place): `task_github_issue.remote_state`
  (jsonb, the issue content last applied, S6) and `task_github_issue.github_assignees` (jsonb, the issue's assignees as
  last seen, for GitHub-only assignees); **`github_issue_marker`** (`kind`: `issue_closed` | `issue_deleted` |
  `comment_deleted` | `issue_transferred`, `repo_id`, `issue_number`, `issue_node_id`, `github_comment_id?`,
  `remote_at`, `source_link_id?` (cascade: a transfer's reservation lasts as long as that link), `created_at`).
- Migrations only via `yarn db:generate` (07A starts at `0094`, after 06C's `0093`).

### Field mapping (`server/services/github/mapping.ts`, pure)

| Task                    | Issue                                             | Rule                                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| title                   | `title`                                           | as is (GitHub max 256; longer local titles are refused at push with a clear error, not cut)                                                                                                                                                             |
| description             | `body`                                            | `toGithubMarkdown` / `fromGithubMarkdown` (mentions below); `null` body = `''`                                                                                                                                                                          |
| status Done / not Done  | `state` closed / open                             | closed (any `state_reason`: completed, not_planned, duplicate) → Done; reopened → Todo; leaving Done reopens; Done closes with `state_reason: completed`. Backlog / Todo / In progress / Review are local only.                                         |
| type                    | one `type:bug` / `type:story` / `type:task` label | exactly one known `type:*` label sets it; none or several → unchanged. Push removes our other `type:*` labels and adds the one; creates the label if missing.                                                                                           |
| priority                | `priority:low` … `priority:urgent`                | exactly one known `priority:*` label sets it; none → `none`; several → unchanged                                                                                                                                                                        |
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
  delivery that came late). Equal timestamps: the same content is a no-op, other content applies only when its
  `changes.*.from` matches what was applied, else a read is queued (S6; comments also queue a read when it applies). Comments do the same with `comment.updated_at`.
  Lock order everywhere (final, Round 5): workspace repository locks (`repo-lock.ts`) → installation and connection
  rows → issue locks → task space lock (`lockTaskSpaces`). A delivery writes its delivery row before all of them.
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
- **"Since" sweep for missed deliveries:** per connected repository (with `auto_import` true),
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

### Feedback on the App (07C)

- **Per-project settings** (decided 2026-12-08) on `task_project_settings`: `feedback_github_mode`
  (`off` | `task_and_issue` | `issue_only`), `feedback_issue_connection_id` (a connection of this project; set null when
  it goes, which turns auto-create off with a warning in settings) and `feedback_auto_create` (bool). Shown in
  **Feedback settings → GitHub** (the existing tab, rebuilt on the App; project admins), which picks among the
  project's repository connections or connects one through the 06B service (auto-import off, like Tasks settings). "Task + GitHub issue" needs Tasks on (the option is disabled with a note otherwise); "GitHub issue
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

> **Removed in 07D (#186), 2026-12-10.** The product has no customers yet, so nothing was migrated: 07D deleted the
> old integration (`github_integration`, `github_issue_link`, its routes, webhook, UI and `GITHUB_CLIENT_*`) together
> with the move described here (`legacy-migration.ts`, the report, the "Move" button and `yarn github:legacy-migrate`).
> The section is kept as history.

- **`migrateLegacyGithubIntegration(projectId)`** (service, idempotent, one transaction per project after the GitHub
  reads):
  1. find `owner/repo` among the repositories of the project's workspace installations (`GET /installation/repositories`,
     like 06B; installation token);
  2. connect it to the project if not connected (06B service; first connection becomes default; `auto_import` stays
     `null`, which counts as off), set `feedback_github_mode = 'issue_only'` (today's behaviour, decided
     2026-12-08), `feedback_issue_connection_id`, `feedback_auto_create = auto_create_issues`. `auto_sync_status` is
     not carried over: closing always completes linked feedback now;
  3. for every old `github_issue_link`: resolve the issue (REST `GET /repositories/{id}/issues/{n}` with the
     installation token, one by one; see "Decisions made while building 07C2") and write a `feedback_github_issue` row
     (`linked`, with its state); no tasks are created. An issue that is gone is reported, not invented;
  4. turn the old row's `auto_create_issues` / `sync_enabled` off and **clear its stored `access_token`** (an anti-goal
     says no plaintext GitHub tokens; the old integration stores them unencrypted).
  - Works with Tasks off ("issue only" does not need it); nothing switches Tasks on.
- **Until the move** (decided 2026-12-10, see "07C2 decision"): the old integration is read-only; it syncs what it
  linked and creates nothing.
- **Runs:** automatically after an installation is linked or its repositories change (for that workspace's projects
  with an old row), from a "Move to the GitHub App" button in Feedback settings → GitHub (project admins), and from
  `yarn github:legacy-migrate` (all projects; prints the report). Nothing runs at deploy without an installation,
  because the App can only reach repositories a workspace admin installed it on.
- **Report** (`GET /api/workspace/github/legacy` for workspace admins, shown in Workspace settings → GitHub; the CLI
  reports every workspace): projects not migrated with the reason
  (`no_installation`, `repo_not_reachable`, `github_unavailable`, `one_way_repository`; links not moved are counted).
  Projects the App cannot reach are reported, never dropped (stage 06 inheritance).
- **07D removes** `github_integration`, the old `github_issue_link` (one migration), `/api/github/issues*`,
  `/api/github/webhook`, `/api/projects/[slug]/github*`, `/api/auth/callback/github/integration`,
  `server/utils/github-integration.ts`, `server/utils/github-webhook.ts` helpers no longer used, the old-integration
  parts of the Feedback settings GitHub tab and its "Move to the GitHub App" button (the App settings from 07C stay),
  the fallback reads, `GITHUB_CLIENT_*` (`.env.example`,
  `nuxt.config.ts`, docs) and tells deployments to delete the old OAuth app (`docs/github-app.md`). Rows left in the
  report when 07D migrates are listed in the migration's notice; the user decides before merge.

## Changes before building 07C (2026-12-09)

`main` now has 07A, 07B, 07B2, 08A, 09A, 09B and 10 (last migration `0098`). What changed for 07C, and what 07C
decides that the sections above left open:

- **Split (budget):** 07C ships as two stacked branches:
  - **07C** (`agent/TASKS-07C-import-feedback`, from `main`): the Repository settings dialog (auto-import, sync
    direction with the one-way warning, defaults for imported issues, routing label, default project), the
    pick-and-import page, and the Inbox "Create task" labels follow-up;
  - **07C2** (`agent/TASKS-07C2-feedback-app`, stacked on 07C): feedback on the App (`feedback_github_issue`, the
    per-project mode, manual action, auto-create, `issues.closed` on issue-only links, reconcile of their state, the
    list / CSV reads) and the legacy migration with its report.
  - 08B (`agent/TASKS-08B-github-labels`) stacks on 07C2.
- **Repository settings dialog** (`components/tasks/TaskGithubRepoSettings.vue`, opened from a Settings button on each
  row of Tasks settings → GitHub; members see it read-only). It replaces the inline Yes / No and label-filter form on
  the rows, which keep a one-line summary. Sections: Import (automatic import; type and priority for imported issues
  without a `type:*` / `priority:*` label; the label convention, read-only; "Import issues…" to the picker), Sync
  (direction), Routing (label filter, Make default). 08B adds Labels. Saved with one PATCH of the changed fields.
- **Sync direction** (`github_repo_connection.sync_direction`, `both` (default) | `from_github`; the plan only named
  it): **GitHub → Veerify only** means Veerify never writes to that repository:
  - deliveries, reads and imports apply as in two-way; a field changed on both sides takes GitHub's value (no
    conflict; a conflict already open is settled to GitHub's value by the next delivery or read);
  - nothing is pushed: field edits, status (Done / reopen), assignees, type / priority, comments, internal toggles,
    deletes (the issue is not closed) and, in 08B, labels. Ops already queued end without writing (the worker checks
    the direction of the link's connection at send time, like the pause checks);
  - no new issues from Veerify in it (Create GitHub issue, quick-create, feedback issues): refused with 409, and the
    pickers leave it out;
  - switching back to two-way pushes what is still different on the Veerify side (fields only GitHub changed were
    already taken); comments written meanwhile are not sent. The dialog shows this warning before saving.
  - The task API shows it (`github.oneWay`) and the task page says "Changes here are not sent to GitHub".
- **Defaults for imported issues** (`default_type`, `default_priority`, nullable = `task` / `none`): the type and
  priority an imported issue gets (auto-import and picker) when it has no single `type:*` / `priority:*` label. The
  type's snapshot takes the same value, so nothing is pushed for it; GitHub reads "no priority label" as None, so the
  priority's snapshot stays `none` and a two-way sync adds the default's `priority:*` label to the issue. This is an
  intended exception to 07A's "a missing label pushes nothing" (which still holds for the type): a default priority is
  a choice the admin made for the repository, so GitHub gets its label. Read "default type / priority mapping" this
  way: the label convention itself stays fixed ("Decisions on the open questions", 5: `type:*` labels).
- **Picker scope:** one repository at a time (the repository filter is a select of the project's connections, the
  first usable one preselected), so "Load more" is a GitHub page cursor and never merges listings. Search uses
  GitHub's issue search (`repo:… is:issue is:open in:title,body`), the filters use the issues listing
  (`assignee=<login>` / `none`). No sidebar entry (Stage 11 rebuilds the Tasks navigation): the picker is linked from
  Tasks settings → GitHub (header and each repository's dialog). "Assigned to me" needs the viewer's GitHub account
  and is disabled with a note otherwise.
- **Picker rows** also say "Already a task" for an address reserved by a transferred issue that kept its task, and
  importing an issue whose pending create (07B) is in flight answers "Already a task".
- **Imports by people** (picker) are created by the importing person (activity actor, follower), carry the issue's
  mapped assignees (none is fine) and use the same create-and-link code as auto-import (`createTaskFromIssue`).

## 07C review rounds (Sol, 2026-12-09; five rounds, fixed after the last)

- **One-way stops at the write boundary:** the direction is read right before every write (with the lease); an op
  stopped there ends and undoes what it marked (push marker; a first-attempt comment delete's mirror). One-way merges
  use the stored snapshot. Residual accepted: a write already sent when one-way is saved can land.
- **Comment ops carry the connection's `direction_revision`** (bumped by every direction change; coalescing keeps a
  stamped value; ops from before `0105` get 0 in `0106`) and end unsent when it changed. One direction decision marks a
  mirror `deleting` and queues its delete; in one-way nothing is marked.
- **Changes made in one-way** (`task_github_comment.one_way_changed_at`, `0107`): set by a real change of text or
  visibility in one-way, cleared by one in two-way. Switching back queues a sync for mirrors left `pending` or
  `deleting`; for a comment changed in one-way it only settles the earlier attempt (adopt a landed post, read an
  uncertain delete) and sends nothing newer until a two-way change.
- **Picker:** re-reads the repository after listing; after building its answer, re-checks project access, Tasks, the
  connection and sharing; tasks of other projects are named only while live and openable with Tasks on (also in
  import answers); reservations match by node id or repository + number.
- **Picker import:** locks project access (project, member, project member `for share`) after the repository and
  installation locks and before the connection rows; checks the requested connection before any link lookup or
  adoption.
- **Defaults:** only a known `priority:*` other than `none` counts as a priority label; a two-way import whose default
  priority GitHub does not show queues the push of its label.
- **Dialog:** saves only what changed since it opened; Make default is part of the same save. The internal-comment
  confirmation says the GitHub copy stays in one-way.

## Decisions made while building 07C2 (2026-12-09)

- **Settings table:** `feedback_github_settings` (own table in `schema/github.ts`) instead of columns on
  `task_project_settings`, which needs a task key and would make the two schema files import each other.
- **"Issue only" needs no sharing confirmation:** it shows nothing of the repository in the project (only the open /
  closed state of issues filed from feedback), so a private repository can take feedback issues without the admin's
  confirmation; "Task + GitHub issue" needs it like any task link. One-way repositories take no feedback issues.
- **Auto-create** is written in the post's own transaction behind a savepoint: a repository that cannot take issues now
  never fails the post (it is logged and the post stays without an issue; the list action files it later).
- **Manual action** is on the feedback list's GitHub column ("Create task + issue" / "Create GitHub issue") and
  `POST /api/feedback/[id]/github-issue`; anyone who can open the project (Tasks on for a task).
- **In progress:** a "task + issue" post moves to in progress when its task's issue is created or adopted (only while
  the project files feedback that way); an "issue only" post when its issue is linked.
- **Reconcile** reads open "issue only" links' state by node id (`issueStates`, batches of 25, at most 500 per
  installation per sweep) and applies missed closes.
- **Legacy migration:** issues of old links are read by REST (`GET /repositories/{id}/issues/{n}`), not GraphQL batches
  (projects have few, and the fake / ETag cache already cover it); outcomes are kept on the old row's
  `settings.appMigration` (no new table). The connection is made without a person (`system`), automatic import left
  unanswered (`null`). Feedback settings shows the old integration only while a project still has one (or the App is
  not set up), with a "Move" row.
- **07D notes stay as planned;** in addition it removes `components/feedback/settings/FeedbackSettingsGithub.vue`'s old
  section and `WorkspaceGithubLegacy.vue`, and `yarn github:legacy-migrate`.

## 07C2 review rounds (Sol, 2026-12-09; five rounds, fixed after the last)

- **One issue per post:** App filings and the old integration's manual action take one per-post claim (an advisory
  lock) and check every kind of link; the old manual action holds it (and the old row) while it creates the issue.
  A new post's old-integration create skips App auto-filing; one created while the project moved is recorded on the
  move's own connection, only when GitHub's answer names that repository.
- **Every route that creates posts** files through one helper (board, public board, app keys), behind a savepoint;
  posts made from Inbox conversations are not filed automatically (support text).
- **Privacy:** imported issues link only posts of the task's project; GitHub details in the feedback list only for
  project members.
- **Retry:** a refused create (422) or one stopped before its POST forgets its attempt; retry may move either kind of
  unsent filing to the chosen repository (conditional updates; workers reserve only where they read). Refusals,
  one-way stops and a lost repository show a reason, and the list offers Retry.
- **Closes:** first-seen-closed issues complete their posts (issue-only, task-backed through the normal close, and the
  move); the reconcile rotates and isolates failing batches.
- **Lock order:** a delivery locks every post it can change (`no key update`, sorted) right after the issue lock and
  before the task space; posts before their issue-only links everywhere.
- **The move:** links verified by their stored URL; App left `off` becomes issue only; target re-checked under the
  cutover lock (one-way / unreachable reported); links written meanwhile retried; the old token can never come back
  (guarded PUT, OAuth write and attempt reports); feedback issues are created as the app (`create_as_app`).

## 07C2 bot review (Cubic, 2026-12-10)

- **The move** finds the repository past the 1,000-per-installation listing cap by asking each cut-short installation
  for it directly; links it cannot move (issue gone, another repository, a pull request, an issue linked to another
  post) are counted and remembered on the record (`unmoved`), so later runs only move links written after the move.
- **Repositories added** to an installation queue the workspace's move as an after-commit effect of the delivery.
- **Reconcile:** the "issue only" pass respects the background quota share and stops on a rate limit.
- **Worker:** a stopped or refused `feedback_issue` writes its row only under the op's lease.
- **Settings:** a `connectionId` saved while `off` must still be one of the project's; the admin's connection list is
  checked for "Task + GitHub issue" (so the form disables unconfirmed private repositories for that mode), and
  connecting a private repository there asks for the sharing confirmation.
- **Not changed:** a Tasks-off disconnect of a repository connected for feedback (product decision; Tasks settings
  disconnects it), hiding the repository name from members (the feedback list's issue links name it already, as the
  old integration did), and chunking the background move (it runs per project after the delivery commits).

## 07C2 independent review (2026-12-10)

- **Destination changes:** App filing (manual and automatic) reads the settings again under the repository lock
  (`for share`); the settings PUT takes the repository locks of the connection it replaces and of the one chosen
  before the settings row (`for update`), so the two serialize. A filing that finds them changed throws
  `RepositoryLocksChanged`: the manual route runs again (`withRepositoryLockRetry`, 409 when it keeps changing),
  automatic filing gives up (logged; a second repository lock could not be taken in order) and the list files it.
- **Old automatic create** (`legacy-auto-create.ts`): checked again under the old row's lock (`for share`) right before
  its POST: same project and repository, auto-create and sync on, a token, not moved, the App off.
- **Unknown old create:** a post whose old-integration create got no answer (or a 5xx) is marked
  (`feedback.legacy_github_attempt_at`, migration 0112). Every filing (App manual and automatic, old manual) refuses it
  with 409 `GITHUB_ISSUE_MAY_EXIST` until a person sends `confirmNoIssue: true` (the list asks "Check GitHub first"),
  which clears the mark.
- **The move:** links are written with the connection as locked; one moved to another installation or repository
  since the GitHub reads is not cut over in that run. A rerun reads only late links (not moved and not recorded as
  unmovable) and adds to the record read under the lock.
- **Settings:** one-way is reported before `not_shared`, so the form disables a private one-way repository in "issue
  only" mode too. A finished Move reloads the App section.

## 07C2 bot review, second round (Cubic, 2026-12-10)

- The direct lookup past the listing cap also asks GitHub for a token narrowed to the repository (minted only for
  repositories the installation was given), so an unlisted public repository is not reachable.
- An overlapping move deletes a connection it made only while nothing uses it (feedback settings, feedback issues,
  sync ops, task links).
- A moved project reports `hasAccessToken: false`. Connecting reports success even when the refresh after it fails;
  the move's counts go in its toast; the list's 5 s refresh while an issue is on its way is silent.

## 07C2 independent review, second round (2026-12-10)

- **One lock per project** for where its feedback goes on GitHub (`lockFeedbackGithubProject`,
  `server/services/github/feedback-lock.ts`), taken first by every transaction that files a post or changes the
  destination: App manual and automatic filing, the App settings PUT, the old integration's manual filing, automatic
  create and PUT, and the move (connection step and cutover). Lock order: this lock → workspace repository locks → the
  old `github_integration` row → settings and connection rows → the per-post claim → task space locks. The destination
  check and the claim (or the old POST) run under it, so a filing never uses a destination changed meanwhile, and the
  old manual filing, an App filing of the same post and the move can no longer deadlock.
- **The move** checks its record under that lock before connecting: once another run finished, it makes no connection
  (the cleanup delete is gone).
- **Old manual action:** records `legacy_github_attempt_at` in its own committed write right before the POST; a lost
  answer or a 5xx keeps it, a refusal or the committed link clears it.
- **Access past the listing cap** is proven by a newly minted narrowed token (`installationToken(..., { fresh: true })`).
- **Feedback list:** a background refresh is skipped while a foreground load runs and its answer is dropped when one
  started since.

## 07C2 decision: the old integration is read-only (user decision, 2026-12-10)

> **Removed in 07D (#186):** the read-only old integration is gone; see "Legacy migration (07C) and removal (07D)".

The review rounds above kept finding races between the old integration creating issues and the App filing the same
posts. Decided instead: from 07C2 the old per-project integration **creates nothing and cannot be changed**; it only
keeps syncing the issues it already linked until the project moves (or 07D removes it). This supersedes the "old
automatic create", "unknown old create" and "old manual action" bullets of the two independent reviews above.

- `POST /api/github/issues`, `PUT /api/projects/[slug]/github` and `GET /api/projects/[slug]/github/connect` answer
  410 `OLD_GITHUB_INTEGRATION_READ_ONLY` (deprecated in the OpenAPI); the OAuth return saves nothing and goes back to
  Feedback settings → GitHub. A new post is filed only by the App (`lockForAutoFiling` takes the project lock only
  when App auto-create is on).
- Removed: `legacy-auto-create.ts`, `feedback.legacy_github_attempt_at` (migration 0112 was never released, so it was
  deleted rather than reverted), `GITHUB_ISSUE_MAY_EXIST` / `confirmNoIssue` and the list's "Check GitHub first".
- Feedback settings → GitHub shows the old integration as a read-only row (its repository) with the Move button (or
  how to set up the App); the list's action is App-only.
- The project lock now covers App filing, its settings PUT and the move. `GITHUB_CLIENT_*` is unused; 07D (#186)
  removes the old tables, routes, sync and variables once the legacy report is empty.

## Open questions for 07C (recommendations)

1. **A "Veerify → GitHub only" direction?** Recommended: not now. It needs GitHub's changes to be ignored while the
   snapshot still moves, and closing on GitHub would no longer complete feedback; nobody asked for it.
2. **Picker across all repositories at once?** Recommended: no; one repository per listing keeps paging honest. Revisit
   if projects routinely connect many repositories.
3. **Feedback issues on a one-way repository?** Decided: refused (one-way means Veerify never writes there). Feedback
   settings cannot pick such a connection; when the chosen one turns one-way, new posts are still created, without an
   issue (auto-create skips them, logged), the pending ones show "syncs GitHub → Veerify only" with Retry in the list,
   and switching back to two-way creates them (07C2, `tests/integration/github-feedback-issues.test.ts`).

## Decisions made while building 07A (2026-12-08)

- **Feedback completed on a GitHub close ships in 07A** for posts linked to the task (`task_feedback_link`): the
  inbound handler already sees the task closed from GitHub (`completeFeedbackForGithubClose`, after commit, never
  throws). 07C adds the `feedback_github_issue` side.
- **`github_sync_op` is created in 07A** (all planned columns), since 07A queues reads (`comments_read`, `issue_read`, `repo_read`).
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

## Decisions made while building 07B (2026-12-08)

- **Split:** 07B (worker, pushes, create, conflicts) reached the ~3000-line budget, so the reconcile and the
  installation-lifecycle follow-ups ship as **07B2** on a stacked branch.
- **One migration** (`0095`, as finally generated after the review rounds) adds to `task_github_issue` the push state
  (`sync_error`, `sync_error_at`, `comment_sync_error`, `comment_sync_error_at`, `push_in_flight`), the create attempt
  (`create_attempt_at` / `_by` / `_id`) and the reconcile columns 07B2 uses (`fingerprint`, `next_read_at`,
  `read_failures`, `comments_full_read_at`; added here so the two stacked branches share one migration); to
  `task_github_comment` the post attempt (`post_attempt_at` / `_by` / `_id`) and the `deleting` state; to
  `github_sync_op` `revision`, `last_status` and `lease_token`; to `github_repo_connection` `visibility_revision`.
  **No `pending_nonce`:** a comment echo is adopted by its attempt marker and writer (review rounds 2 and later), the
  worker's write-back links by GitHub's comment id.
- **Ops are deleted when done.** Coalescing bumps `revision`; the worker deletes an op only at the revision it claimed,
  so a change made while it was being sent runs it again. Ops of paused links wait 15 minutes without counting an
  attempt (never dropped); a broken link's ops end.
- **One handler per subject:** `issue_push` and `issue_close` push the task as it is (a deleted task only closes its
  issue, with `state_reason: not_planned`); `comment_push` and `comment_delete` make the issue show the comment as it is
  (public and live → created or edited; internal or deleted → deleted).
- **Push = read through the inbound handler first:** the worker applies the issue it read as a delivery whose action is
  `read` (merging GitHub's changes into the task, recording conflicts), then writes only the fields left on the
  Veerify side. A delivery or read that finds Veerify-side changes (made before 07B or while paused) queues an
  `issue_push` (07A's "first sweep").
- **User token fallback** also on 403 and 404 (a person without access to the repository), once, then the
  installation token.
- **Comment edits:** a comment posted with the installation token (it has the via-Veerify line) is edited with it; any
  other with its author's token, else the installation token.
- **Lost answers:** a create (issue or comment) whose request failed without an answer (network, 5xx) looks for what it
  may have created (issues of the repository since the link was written with the posted title; comments by text)
  before posting again.
- **Created issues:** the posted values are the pending link's snapshot (adoption by repository and title); labels
  GitHub dropped (a person without push access) are snapshotted as `''`, so the push that follows adds them with the
  installation token. A task's existing comments are not copied to a new issue; comments written while it is being
  created go out once it exists.
- **Resolving a conflict sets the field's snapshot to GitHub's side** (the plan said "left at the old base", which
  would make the push see both sides changed again): taking GitHub's converges, keeping Veerify's or an edit is pushed.
- **`comments_read`:** comments from before the issue became a task notify nobody; synced comments that are gone from
  GitHub are deleted locally.
- **301 on an issue:** the read resolves the repository by id; a new name is followed (connections and links renamed),
  the same name means the issue itself moved: broken `transferred` (07B2's reconcile may follow it).
- **`repo_read`** applies the visibility GitHub returns both ways; a connection that may share its issues again queues
  `issue_read` for its links.

## 07B2 final check (Sol, 2026-12-09)

- **Changed versions (U1):** the walk applies an issue once per state, not per id and `updated_at`: a version that changed
  within the same second (an assignment) is run through the import rule again.
- **Tied seconds (U2):** pages within one tied second (more than 100 issues updated in it) do not count against the
  10-page budget (up to 100 more pages); leaving a tie, full page or not, lists everything after the tied second again
  from its start, so an issue an edit shifted onto a page already read is not skipped.
- **Tied seconds that shift (X2, review of the PR fixes; second check):** before a tied second is left (or the walk
  ends in it), its pages are read again until a pass lists exactly the issue versions up to that second, in the same
  order, as the read before it (at most three passes, within their own 100 pages per walk); an issue closed or edited
  while they were read can shift another one onto a page already read, even twice. Issues after the tie do not count,
  so one that keeps changing does not hold the tie. Still shifting, or out of pages: the checkpoint stays at the tied
  second and the next sweep reads it again.
- **After a tied second (V1, final check 5):** the next page is asked from the tied second itself, not the one after: if
  GitHub lists the tied second again (its `since` includes the second asked for), the next second is asked for by
  itself. Either way the second after a tie is never left out.
- **Settings changed during a walk (U3, V3):** checkpoints move only when no connection of the repository through the
  installation (not only the walked ones: an older one can take the routing while its project briefly has Tasks on) and
  none of their projects changed (`updated_at`), and none was added or removed, since the walk started: an import rule
  that skipped issues meanwhile is listed again. Declined (second check): a connection created and
  removed again within one walk (seconds) is not noticed; a routing revision that survives deletes is not worth it.
- **Migrations (U4):** `0096` is kept as first pushed (`since_swept_at`, `since_cursor`) and `0097` drops
  `since_cursor`, so a database migrated at any pushed 07B2 tip upgrades. Only agent databases applied the regenerated
  `0096` of `47b230e2`; `0097` drops the column only if it exists (V4), so those upgrade too (Drizzle skips the older
  restored `0096` there, whose column they already have).

## 07B2 since sweep by keyset (extra Sol check, 2026-12-08)

- **Keyset paging (T2, S2):** the since walk lists open issues by `updated_at` ascending and asks each next page from
  the newest `updated_at` seen, never by page number, each page asked from one second before that cursor (GitHub's
  `since` may leave the exact second out, and an issue edited during the walk can land in the cursor's second), so an
  issue edited during the walk only moves later (it is seen again; the same id and `updated_at` is applied once) and
  nothing slips behind the cursor; no window is replayed forever. A walk reads at most 10 pages per sweep. The
  checkpoint (`since_swept_at`) is the newest `updated_at` fully processed, in GitHub's clock (the next walk starts
  there); after an issue that could not be applied it is that issue's `updated_at`. `since_cursor` is dropped again by `0097` (U4).
- **Identical timestamps:** a page filled by one single `updated_at` (the cursor's own) continues by page number within
  that timestamp (see "07B2 final check", U2). Known limit: more than 10,000 issues updated in one second would keep
  the walk on that second.
- **Visibility per group (S1):** each checkpoint group reads the repository's visibility right before its own listing
  and uses it for eligibility; after every page the visibility is read again and the strictest seen applies.

## 07B2 review round 3 (Sol, 2026-12-08; last round, fixed after it)

- **Checkpoints per connection (T1):** connections of a repository are listed together only when they stopped at the same
  point (cursor and watermark); one that becomes eligible later starts from its own watermark.
- **Pages that moved (T2):** replaced by keyset paging (below).
- **Public again (T3):** when GitHub reports public and an auto-import connection the since sweep covers still stores
  something stricter, the sweep queues that connection's `repo_read` (revision-checked), the only path back to public.

## 07B2 review round 2 (Sol, 2026-12-08)

- **Since cursor (S1):** replaced by keyset paging (below). The installation listing follows every page (up to 1,000).
- **Per-connection watermark (S2):** only connections that could take every listed issue (still of the installation,
  reaching the repository, importing automatically, Tasks on, allowed to share the content as listed), both when the
  listing started and when the watermark is written, move on; the others keep theirs and list again.
- **Stricter visibility (S3):** the since sweep applies the stricter of the visibility read before and after the listing,
  and only connections whose confirmation covers the first one are listed at all.
- **Failed batches (S4)** write their retry state under the link's locks, only while the link is still where it was.
- **Renames (S5)** from the installation listing apply only where the stored name is still the one read before
  listing; a delivery's newer name stays.

## 07B2 review round 1 (Sol, 2026-12-08)

- **Since sweep visibility (R1):** the repository's visibility is read again after the listing and applied with it; a
  repository that cannot be read then is skipped.
- **Lock order (R2):** fingerprint write-backs take the workspace repository lock, the issue lock and the link row (still
  linked at that address through this installation) before queueing reads.
- **Stale listings (R3):** the installation's `repository_access_revision` is read before listing and compared under the
  lock; a listing older than a delivery is not applied. A listing that changes access bumps the revision.
- **Installation row last check (R4):** once the installation row is locked (`for update`), every repository it touches
  must be among the locks held, and it must be the row they were taken for; otherwise the transaction runs again
  (deliveries, relink, unlink).
- **Watermark (R5):** the checkpoint moves only as far as issues were applied by an active installation, under the
  repository lock and the installation row, and only for connections still of that installation and reachable.
- **Pagination (R6):** replaced by keyset paging ("07B2 since sweep by keyset").
- **Fair polling (R7):** Tasks-off projects are filtered before the limit; links are taken never-looked-at first, then by
  `next_read_at` (open issues are due "now" after each look, so the longest waiting come first).
- **Read on open (R8):** queued only when no read is pending, so an op that is running or backing off is left alone.

## Verified against GitHub (2026-12-08)

- **Writes by repository id work** (user check on Frogbyte-io/sandbox through the production App): `POST
/repositories/{id}/issues` (201), `PATCH` an issue (200), add / remove labels (200 / 200), create / edit / delete a
  comment (201 / 200 / 204), and closing with `state_reason: not_planned` (200). The design keeps every issue, label and
  comment call on `/repositories/{id}/...`.

## Follow-ups (07B)

- **Realtime in Playwright:** the Playwright-started test server logged Redis publish errors and open pages did not
  refresh on `tasks.changed`; the GitHub specs reload, and the task page re-checks while its issue is being created.
  Find out why the test server's realtime does not reach pages (outside Stage 07).

## Decisions made while building 07B2 (2026-12-08)

- **Pacing** (the sweep runs every 10 minutes, so "every 5 minutes" for quiet open issues cannot happen): open or
  recently active (updated in the last 30 minutes) issues are looked at every sweep; closed ones every 30 minutes;
  closed for more than a day not at all (webhooks still apply); a batch that could not be read waits 15 minutes.
- **Fingerprints** compare with what the link applied last (`remote_state` and `remote_updated_at`) until a fingerprint
  is stored, so the first sweep reads nothing that did not change. A different status fingerprint queues `issue_read`,
  a different comment fingerprint (or an issue active in the last 30 minutes whose comments were last read fully more
  than 30 minutes ago) `comments_read`; the worker does the reads with everything 07B checks (visibility, markers,
  locks). An unknown node queues `issue_read`, which tells deleted, moved and renamed apart.
- **"Since" sweep** per auto-import repository: open issues updated since each connection's checkpoint (a day back the
  first time), each applied like an `opened` delivery (routing, the import rule, adoption of pending creates by their
  marker, the visibility GitHub reports now); the checkpoint `since_swept_at` (migration `0096`) follows the keyset
  walk ("07B2 since sweep by keyset").
- **The installation's listing** (`GET /installation/repositories`, ETag) applies renames, access restored or (with a
  complete listing) lost, and moves connections stranded under another installation of the workspace (S9), under the
  workspace repository locks and then the installation rows of the move.
- **Access restored** (a repository added back or moved here, an unsuspended installation, the listing): the links are
  read again at once (`issue_read` and `comments_read`).
- **Read on open:** opening a task queues an `issue_read` unless the link synced in the last minute; several viewers
  fold into one op.
- **Lifecycle hardening:** deliveries other than issues and comments, unlink and relink lock every workspace repository
  of the installation (connections and links, S21), read the set again under the locks, lock repositories that appeared
  meanwhile when they sort after every one held, and otherwise run the whole transaction again (S20). `findLink` never
  locks another workspace's link (it only reads that one exists, S13). Relink locks the lifecycle row and the
  installation row before the membership (S17). The transfer-vs-move test strands the destination connection so the
  move adopts it (S23).

## 07B review-thread fixes, Sol check (2026-12-09)

- **Writer by id (W1):** an attempt made with a person's token records their GitHub user id (`id:<n>`, from
  `user.github_id`), not their login, so a rename while it is in flight does not hide our own echo; the App's bot and
  people without a known id are still matched by login.
- **Only objects created after the attempt (W2):** adoption (webhook or recovery) also needs the object to be created
  after the attempt (a minute of clock skew allowed), so an older issue or comment someone edited the marker into is
  never taken. A delivery carrying a pending attempt's marker and writer that is an `edited` one, or created before the
  attempt, is held: neither adopted nor imported, the create's answer or its recovery listing decides. Recovery that
  finds more than one marked object (by GitHub id) waits instead of choosing.
- **Mentions kept when editing a conflict (W3):** Veerify mentions already in an edited description are kept exactly;
  only `@login` outside them and outside code is converted (code is split out first). Text taken from GitHub never
  keeps that form.
- **GitHub's named deadline (W4):** a `Retry-After` (any status) holds for a change queued while the attempt was in
  flight. An edit queued after the failure still keeps only a rate limit's deadline (403, 429): holding edits after
  any 503 would delay them by the ordinary backoff during an outage. Declined: a separate column for GitHub's
  deadline (GitHub sends `Retry-After` almost only with rate limits).

## 07B review round 5 (Sol, 2026-12-08; last round, fixed after it)

- **Echo before answer (F1):** a push records what it writes (`task_github_issue.push_in_flight`) before sending it;
  the merge counts a field as agreed when GitHub already shows that value, so our own echo arriving before the answer
  is never a change on GitHub, and a Veerify edit made meanwhile is pushed next instead of becoming a conflict. The
  write-back clears it.
- **Sync errors per kind of op (F2, final check G2):** issue pushes keep their error in `sync_error`, comment syncs in
  `comment_sync_error`; each success clears only its own, so neither hides or clears the other. The task shows the push
  error first, else the comment error.

## 07B final check (Sol, 2026-12-08)

- **Push marker retired (G1):** a push that finds nothing left to write (its earlier attempt's answer was lost but the
  write landed) clears `push_in_flight` under the lease, so a later GitHub edit back to that value is never taken for
  our echo.
- **Lock order (G3):** recording the push marker and completing a comment delete lock the link (or mirror) row before
  the op row, as deliveries and write-backs do.

## 07B review round 4 (Sol, 2026-12-08)

- **Hidden while posting, echo first (E1):** a comment echo adopts the attempt's mirror whether it is `pending` or
  `deleting` (hidden during the post); a `deleting` mirror keeps that state when the echo or the answer gives it its
  id, and its delete is queued, so the copy goes from GitHub. A mirror already `deleted` is never relinked.
- **Assignees GitHub skips (E2):** only assignee changes GitHub's answer confirms become the snapshot; one it skipped
  (someone who cannot be assigned in the repository) stays on the task as a Veerify-side change, and the task shows
  "GitHub did not accept every assignee change". It is sent again with the next push of the task.

## 07B review round 3 (Sol, 2026-12-08)

- **Visibility after every fetch (D1):** a GitHub comment edit and a recovered create are applied only after the
  repository's visibility is confirmed again, once their content was fetched.
- **Comment attempts (D2, D4):** the attempt is recorded in one transaction that re-checks the comment (still public,
  live, same text), its mirror (as read) and the op's lease; otherwise nothing is posted and the op runs again. Hiding
  a comment marks a mirror that is still being posted `deleting` too; when its answer arrives it keeps that state and a
  delete is queued, so the copy goes again. Issue create attempts are recorded under the lease likewise.
- **Assignees (D3):** after an assignee write, the snapshot is the issue's assignees as read with Veerify's adds and
  removes, not GitHub's whole answer; anyone else assigned meanwhile is read in (the answer then differs from what was
  expected, so the issue is read again).
- **Markers edited away (D5):** when a create whose answer was lost finds no issue with its marker but an unlinked
  issue of the repository with the same title by the same login since the attempt, it does not post again: the task
  shows "Veerify cannot tell yet whether the issue was created" and the op checks every 15 minutes. Rare (needs a lost
  answer and an edit removing the marker); a project admin can delete the duplicate or the task.
- **Reads based on a state (D6):** a read is applied only while the link still holds the issue state it had when the
  read was sent; a delivery applied meanwhile (even within the same second) makes it read again.

## 07B review round 2 (Sol, 2026-12-08)

- **Repository id in every path (C2):** issue, label and comment calls go to `/repositories/{id}/...` (the form
  GitHub's own redirects use), never `owner/repo`, so a rename can never send a write to another repository; a
  comment is posted only after reading that the issue at the link's number is still the linked one.
- **Fresh visibility gates every op (C1):** the by-id read applies a private or internal visibility at once (as a
  delivery would) and the op waits unless this link's connection has the sharing confirmation; reads confirm the
  visibility again after fetching content and apply it with that.
- **Leases (C3):** an expired lease is never renewed; every single write renews it (`CallContext.beforeWrite`), label
  creation included, and every write-back checks it in its transaction.
- **Attempt markers in the posted text (C4):** each issue or comment POST carries `<!-- veerify:<attempt id> -->`
  (hidden by GitHub; stripped from everything Veerify compares or shows). Only an object carrying the marker of a
  pending attempt is adopted. Before posting again, every issue created since the attempt (or every comment since
  it) is listed; when the listing cannot reach back that far the op waits instead of posting.
- **Write-back (C5):** applies only while the link still holds the state the push read (`updated_at` and content);
  when GitHub's answer shows other fields changed, the answer is not recorded as applied and the issue is read again.
- **Hiding a comment (C6):** the change that makes a synced comment internal (or deletes it) marks its mirror
  `deleting` in the same transaction; a GitHub delete of a comment that is internal now only completes the mirror.
- **Deleted tasks (C7):** a read may break the link of a deleted task (its close then ends).
- **Follow-up pushes (C8)** are queued in the transaction that links a created issue (worker answer or echo adoption).
- **Read requests (C9)** from deliveries fold into a pending read with a new revision, so a read in flight whose answer
  is stale runs again.
- **Comment attribution (C10):** inbound edits compare in the snapshot's form (with the via-Veerify line when it has
  one), and text from GitHub is stored without the via-Veerify line and the marker.
- **Task page (C11):** the worker announces task changes after each op; the task page also looks again every few
  seconds while its issue is being created.

## 07B review round 1 (Sol, 2026-12-08)

- **Repository by id first (B1, B4):** every op resolves its repository with `GET /repositories/{id}` (installation
  token, ETag-cached) before reading or writing. A new name is applied and the op runs again; the visibility GitHub
  returns goes into the inbound handler with what was read (unknown counts as private), so a repository that turned
  private is tightened and paused before any of its new content is applied, and no write ever goes to another
  repository that took the old name.
- **`visibility_revision` (B2):** bumped by every private / internal delivery (also when the stored value already says
  so) and every repository read; a `repo_read` applies its answer only when the revision is still the one it saw
  before asking GitHub.
- **Pause checked per link (B3):** the worker checks Tasks, the link's own installation (same workspace, not
  suspended) and a connection of the repository through it in the task's project (not access-lost, sharing allowed),
  for pending creates too.
- **Attempt markers (B5):** before every issue or comment POST the worker records when it started and the login it
  posts as (`create_attempt_at` / `_by`, `post_attempt_at` / `_by`). Only an object by that login, created since then,
  with the posted title / text, is adopted (echoes and lost answers); a pending create is never adopted before its
  first attempt, and any earlier attempt is looked for before posting again, whatever the op's last status.
- **Leases (B6, B7):** the worker claims one op at a time with a lease token (10 minutes, renewed before every write);
  finishing, failing and deferring need the token, and a write after the lease was lost is never sent. Claims are
  serialized by an advisory lock and never take an op of a task (or connection) that has another op leased, so the
  ops of one task run one after another and each sees the newest state.
- **Write-back guard (B8):** the snapshot of pushed fields moves only while the link is at the address written to and
  no newer issue state was applied meanwhile; otherwise the push runs again. Comment write-backs likewise.
- **`deleting` (B9):** a mirror being deleted on GitHub is marked first; its delete echo then only completes it and
  never deletes the task comment.
- **404s (B10):** only the installation token's 404 counts as "gone"; a person's 404 falls back to it.
- **Moved issues (B11):** a push whose issue cannot be read waits (1 minute) while an `issue_read` checks it, so a
  close is not lost; it ends when the link broke.
- **Labels (B12):** the new label is added before the old ones are removed, and the label set GitHub answers is what is
  written back.
- **Lost comments in listings (B14):** a synced comment missing from a listing is deleted only after GitHub answers
  404 for it; the full read counts as done only when the listing was complete.
- **Quota (B15):** only installation-token answers update the quota guard; a rate-limited `repo_read` retries.
- **Created issue snapshot (B16):** after a create (or its adoption) the snapshot is the issue as GitHub made it
  (`priority:*` absent = `none`, a missing type label = `''`, its assignees), so labels and assignees GitHub dropped
  are pushed afterwards and never taken back into the task.
- **Conflict resolution lock order (B13):** repository lock, issue lock, the link row (address re-checked, retried
  when it moved), then the task space.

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
8. **`auto_import` — decided: a per-connection setting.** Revised 2026-12-08 (user feedback): off when connecting,
   turned on per repository in Tasks settings; existing 06B connections (`null`) count as off, no banner.
9. **When 07D merges — decided:** when the production legacy report is empty, or the user accepts the rows it lists.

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
`components/tasks/TaskGithubRepos.vue` (the per-connection auto-import control; connections start off and `null` shows
as off), `server/api/tasks/projects/[projectId]/github/connections/index.post.ts`
(`autoImport` required) and `[connectionId].patch.ts` (`autoImport`), `server/services/scheduler/tasks/github-deliveries-prune.ts`;
tests `tests/integration/github-task-dto.test.ts`, `tests/integration/github-repos.test.ts` (extended),
`tests/e2e/tasks-github-sync.spec.ts`.

- [ ] Integration: connecting without `autoImport` is 400; with Yes / No stores it; only project admins change it;
      the connections list returns `autoImport: null` for unanswered ones.
- [ ] Playwright (fake GitHub + signed webhooks): an issue opened and assigned to the signed-in member appears on the
      board with its issue number; closing it on GitHub moves the card to Done; a deleted issue shows "Issue deleted";
      the task page links to the issue; a paused link shows "Not syncing"; connecting a repository asks nothing about
      auto-import and starts it off; turning it on per repository imports assigned issues; a seeded 06B connection
      (`null`) shows as off with no banner and imports nothing; a member sees the choice read-only.
- [ ] Gates: `yarn typecheck`, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, unit,
      GitHub and tasks integration tests, `tests/e2e/tasks-github*.spec.ts` and `tests/e2e/tasks.spec.ts` with
      `--workers=2`.

# Part 07B — outbound sync and conflicts (`agent/TASKS-07B-push`, stacked on 07A; Task 4 is 07B2, `agent/TASKS-07B2-reconcile`)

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

### Task 4: Reconcile (ships in 07B2, `agent/TASKS-07B2-reconcile`; see "Decisions made while building 07B2")

**Files (as built):** `server/services/github/reconcile.ts` (`reconcileSweep`, `nodeFingerprint`,
`appliedFingerprint`; the fingerprint, since and installation-listing passes inside), `server/services/github/graphql.ts`,
`server/services/scheduler/tasks/github-reconcile.ts`, the read-on-open hook in the task GET route
(`requestFreshRead`); tests `tests/integration/github-reconcile.test.ts`.

- [ ] Tests: unchanged fingerprints cause no full read and no write; a missed `edited` is applied; a missed `opened`
      assigned to a member is imported by the since sweep; batches of 25 and one failing alias only affect its issue;
      pacing per issue; a 304 reuses the stored body; a deleted / transferred issue is detected; access restored → a
      full read merges both sides; a stuck `pending_create` is adopted, not created twice.
- [ ] Gates as in 07A, plus `tests/e2e/tasks-github-conflict.spec.ts`.

# Part 07C — import picker and feedback on the App (`agent/TASKS-07C-import-feedback` from `main`; Tasks 2–3 in 07C2)

### Task 0: Repository settings dialog (added 2026-12-09)

**Files:** `server/database/schema/github.ts` (`sync_direction`, `default_type`, `default_priority`), migration,
`server/services/github/repos.ts` (DTO and `updateConnection`), the connection PATCH route, `sync-inbound.ts`
(defaults at import, GitHub wins in one-way), `sync-outbound.ts` / `sync-worker.ts` (no writes in one-way),
`issue-create.ts` (409), `task-state.ts` (`oneWay`), `components/tasks/TaskGithubRepoSettings.vue`,
`TaskGithubRepos.vue` (rows: summary + Settings), `lib/github-repo-settings.ts` (pure helpers); tests
`tests/github-repo-settings.test.ts`, `tests/integration/github-repo-settings.test.ts`,
`tests/e2e/tasks-github-repo-settings.spec.ts`.

- [ ] Integration: PATCH stores direction and defaults (admins only, members 403, bad values 400); an import without
      labels takes the defaults; in one-way a task edit, a comment and a delete write nothing to GitHub, a field changed
      on both sides takes GitHub's; Create GitHub issue is 409; back to two-way pushes the Veerify-only change.
- [ ] Playwright: open the dialog, switch to GitHub → Veerify only (the warning lists what is not sent back), set the
      default type, save; a member sees it read-only.

### Task 1: Pick-and-import

**Files:** `server/services/github/picker.ts`, routes `server/api/tasks/projects/[projectId]/github/issues.get.ts`,
`issues/import.post.ts`, `pages/tasks/github/import.vue`, `components/tasks/TaskGithubImport.vue`, `nuxt.config.ts`
(`DASHBOARD_PAGE` covers `/tasks`), `middleware/auth.global.ts` (`/tasks` is protected); tests
`tests/integration/github-picker.test.ts`, `tests/e2e/tasks-github-import.spec.ts`. No sidebar entry (see "Changes
before building 07C").

- [ ] Tests: filters (me / unassigned / all), already linked and routed elsewhere marked without project names,
      unrouted importable, import is idempotent under a concurrent webhook, non-members refused.
- [ ] Playwright: open the picker, filter "Unassigned", import two issues, they appear in Backlog and leave the list.

### Task 1b: Inbox "Create task" offers labels (follow-up, 2026-12-09)

`components/tasks/ConversationLinkedTasks.vue` lets quick-create load the project's lists itself (epics, people and
labels), so the Labels field shows as in quick-create; Playwright in `tests/e2e/tasks-inbox.spec.ts` (or the existing
inbox tasks spec).

### Task 2 (07C2): Feedback → GitHub on the App (task + issue, or issue only)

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

### Task 3 (07C2): Legacy migration and report

**Files:** `server/services/github/legacy-migration.ts`, `scripts/github-legacy-migrate.ts` (+ `package.json`
script), `server/api/workspace/github/legacy.get.ts`, a migrate route for project admins, the button in
`components/feedback/settings/FeedbackSettingsGithub.vue`, the hook after installation link / repository changes;
tests `tests/integration/github-legacy-migration.test.ts`.

- [ ] Tests: a reachable repository becomes a connection (`auto_import` left `null`) with mode `issue_only` and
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
