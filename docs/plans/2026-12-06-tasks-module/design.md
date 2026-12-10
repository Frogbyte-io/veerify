# Tasks module — design

Date: 2026-12-06 · Status: approved 2026-12-06 · Supersedes the earlier Obsidian/releet design (2026-12-05)

A task management module in Veerify for small teams: Kanban, list, my tasks, saved views, personal tasks, epics, ticket keys and two-way GitHub issue sync. Built first for Frogbyte's own team, shipped as a Veerify feature on all plans, switched on per project like the other tools in `lib/modules.ts`.

## Intent and why

The team's work is split across tools and context gets lost between them. Veerify already holds the team's feedback, roadmap and support, so tasks belong next to them: feedback turns into tasks, tasks turn into GitHub issues, and progress flows back. Customers get the same thing: a lightweight Jira-style task board connected to their feedback and their GitHub.

Success: the team plans and runs its week from the Veerify board. Developers never copy anything by hand between an issue and a task. Nobody stops trusting the tool because an edit vanished.

## Goals (v1)

- A task entity scoped to a project, with a per-project key (`VEER-31`), type (bug, story, task), status, priority, assignees, optional epic, optional product, optional start and due dates, description (markdown) and sort position.
- Epics per project, with progress.
- Views: Kanban board (drag and drop), List/table, Timeline, My tasks (across projects), All projects, Epic overview.
- Personal tasks ("fix the server", "check the invoice") that belong to one person instead of a team project, stored in a built-in personal space. Tasks move between personal and projects.
- Due dates with Overdue / Today / Next 7 days grouping, due-date reminders, recurring tasks, and following a task.
- Create a task from an Inbox conversation.
- Saved views, private or shared with the workspace, shown as tabs on the page they were made on.
- Quick-create: the `N` shortcut, the global command palette (#125) and a "New task" button on task pages; "Create task" from a feedback post. No task button in the dashboard header.
- A Tasks settings page per project (`/tasks/settings`, like `/inbox/settings`).
- Comments on tasks, synced two-way with GitHub issue comments, with an "internal" toggle for comments that never leave Veerify, and `@` mentions of people that notify them.
- Link tasks to feedback posts. When a task is completed, offer a one-click update of the linked posts to completed (through the existing feedback status flow, which notifies the project's members in the app, people subscribed to the post in the app or by email, contacts of linked support conversations and the project's Discord webhook).
- GitHub via a GitHub App:
  - many repos per project and many projects per repo;
  - create an issue from a task;
  - auto-import issues assigned to project members;
  - pick-and-import;
  - two-way sync of open/closed, title, description, assignees, type and priority labels and comments, with conflict detection.
- Notifications through the existing `notification` system (web push once PR #124 lands) for: assigned to me, a mention in a task comment, and a sync conflict on my task.
- A per-project tool toggle (a new entry in `lib/modules.ts`, shown in the project's Tools tab), available on all plans. The Tools tab only switches Tasks on and off and links to Tasks settings.
- "Sign in with GitHub" moves onto the GitHub App's OAuth client. One consent gives login plus the user-to-server token for acting on issues.
- MCP and API keys: task endpoints follow the existing `/api` conventions, so `vfy_usr_` keys and the MCP server can reach them.

## Non-goals (v2)

Sprints, subtasks, PR opened → task moves to Review, configurable task statuses, calendar view, story points, epics ↔ GitHub milestones, GitHub Projects mirroring, an Obsidian client, task history UI, agents (see Designed for agents later), checklists, tasks in Overview's "Needs you", a shared view as a project's default Tasks page, dependencies between tasks on the timeline.

## Anti-goals

- Silently losing an edit or comment made on either side of the sync.
- Internal comments, or anything marked internal, reaching GitHub.
- Storing any GitHub token or key unencrypted.
- Mixing internal tasks into public feedback boards or the public roadmap.
- A GitHub outage or bad webhook breaking anything outside the tasks module.

## Constraints (from the codebase)

- Nuxt 3, Options API only in Vue components, shadcn-vue. Drizzle with Postgres 17; migrations only through `yarn db:generate`. Errors only through `createError()`.
- Access control through `requireAuth` / `requireAuthWithResolvedProject` and `server/utils/project-access.ts`. Use `requireInteractiveSession` for actions an API key must not perform: connecting the GitHub App and linking an account.
- Every endpoint has `@openapi` JSDoc. New dashboard pages are registered in `nuxt.config.ts` `DASHBOARD_PAGE` and `middleware/auth.global.ts`. Every UI change has Playwright coverage. `yarn harness:verify` must pass.
- Reuse what exists:
  - `server/utils/support-counter.ts` pattern for keys;
  - `server/utils/secrets.ts` for encryption;
  - `server/services/scheduler` (Nitro tasks + cron) for reconciliation;
  - `server/services/realtime` for live board updates;
  - `notification` for alerts;
  - better-auth GitHub accounts for user ↔ GitHub login mapping.
- The current GitHub integration (`githubIntegration`, `githubIssueLink`, OAuth connect, `issues.closed` webhook) has no users yet and is replaced, not migrated. (Changed 2026-12-08, user decision: it stays, with its OAuth app and `GITHUB_CLIENT_*`, until Stage 07 creates issues from feedback on the App and migrates its settings; see `stage-06-github-app.md`.) (Removed in 07D, #186, without a migration: no customers yet.)
- Work branches from `main`.

## Approaches considered

1. **New tasks module beside feedback, support and marketing** — chosen. Its own schema file, API, pages and services. It links to feedback but leaves feedback's public behaviour (votes, anonymous authors, public boards) untouched.
2. **Turn feedback items into tasks** by adding an assignee, epic, type and key. Less code, but internal work would mix with public, votable posts.
3. **Obsidian plugin with sync in releet**, and later in Veerify as a backend. Dropped: the team chose a single web UI in Veerify.

GitHub: **one GitHub App plus personal links** — chosen. The alternative was extending the current per-project OAuth integration, where everything happens as whoever connected it and multi-repo support is awkward.

## Data model (new `server/database/schema/tasks.ts`)

- `taskProjectSettings` — per project (the on/off switch itself is the `lib/modules.ts` tool flag): `key` (e.g. `VEER`, unique in workspace), `doneRetentionDays` (default 14).
- `taskCounter` — per project, the next number (same concurrency-safe pattern as `supportCounter`).
- `task`:
  - `id`, `projectId?` (null for personal tasks), `ownerUserId?` (set for personal tasks), `productId?`, `number`, `epicId?`, `type`, `status`, `priority` (none, low, medium, high, urgent; default none);
  - `title`, `description` (markdown), `position` (for ordering within a column);
  - `startDate?`, `dueDate?` (dates, no time), `recurrence?` (jsonb rule: every N days, weeks or months, or on weekdays);
  - `inboxConversationId?` (when created from an Inbox conversation);
  - `createdBy`, timestamps, `completedAt`, `deletedAt`;
  - `conflict` (jsonb, null when clean).
  - Exactly one of `projectId` and `ownerUserId` is set (check constraint).
- `taskAssignee` — task ↔ user (many).
- `taskFollower` — task ↔ user. Creator, assignees and mentioned people follow automatically; anyone with access can follow or unfollow.
- `taskReminder` — `taskId`, `userId`, `remindAt`, `sentAt?`. Defaults come from the user's settings (for example the morning of the due date); the scheduler sends due reminders.
- `epic` — `id`, `projectId`, `number` (shares the project counter, shown as `VEER-E3` or similar: builder's call), `title`, `description`, `status` (open/closed), `targetDate?`.
- `taskComment` — `id`, `taskId`, `authorUserId?`, `githubAuthor?` (login, avatar, for comments from people outside Veerify), `body`, `internal` (bool), timestamps, `deletedAt`.
- `taskFeedbackLink` — task ↔ feedback (many-to-many).
- GitHub (replacing `githubIntegration` / `githubIssueLink`):
  - `githubInstallation` — workspace ↔ GitHub App installation id and account.
  - `githubRepoConnection` — project ↔ repo: `labelFilter?` (issues with this label route here), `isDefault` (gets unmatched issues from the repo; exactly one per repo), `autoImport` (bool).
  - `githubIssueLink` (new shape) — `taskId` ↔ `repo` + `issueNumber` + `issueNodeId`, plus last-synced snapshot: title, body, state, assignees, type label, `syncedAt`.
  - `githubCommentLink` — `taskCommentId` ↔ GitHub comment id, plus last-synced body.
  - User tokens: once login moves onto the App, better-auth's `account` row (`providerId='github'`) holds the user-to-server access and refresh tokens. Turn on better-auth's OAuth token encryption (or wrap with `secrets.ts`), and migrate existing plaintext rows so no token is stored unencrypted.
- The feedback "Create GitHub issue" action becomes "Create task + issue": it creates a task and its issue together, linked to the feedback post. It is shown only when tasks is on for the project. The feedback CSV export (`server/api/feedback/export.get.ts`) reads issue links through `taskFeedbackLink` → `githubIssueLink`.

## Statuses

Fixed five: Backlog, Todo, In progress, Review, Done. They are separate from feedback statuses and not shown publicly.

- Done ⇄ issue closed; every other status ⇄ issue open.
- An issue reopened on GitHub moves its task to Todo.
- Moving a linked task out of Done reopens the issue.
- Done tasks drop off the board after `doneRetentionDays`; the List view still shows them.

## GitHub sync

**Setup:**

- A workspace admin installs the Veerify GitHub App on their GitHub account or org. This is an interactive session only.
- Each project admin connects repos, and optionally a label filter, a default flag and auto-import per connection.
- **GitHub identity comes from the App's login.**
  - "Sign in with GitHub" now uses the GitHub App's OAuth client, replacing the separate OAuth app in `lib/auth.ts`. Existing GitHub-login users re-consent once on their next login.
  - Users who log in another way can connect GitHub from their profile (better-auth account linking).
  - Users are matched to GitHub by the numeric GitHub id in `account.accountId`. The unused `user.githubLogin` / `user.githubId` columns are filled in from it for display.

**Identity:** actions a person takes use their user-to-server token, so GitHub shows them as the author. Anyone not connected acts through the App's installation token. Comments posted that way are prefixed `**Mara** (via Veerify):`.

**Configuration and hosting:**

- We register one Veerify GitHub App for app.veerify.io.
- These come from env and are added to `.env.example`: App ID, slug, client ID, client secret, private key and webhook secret. The old `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` are replaced for sign-in; they stay through Stage 07 for the feedback GitHub integration (2026-12-08).
- A `docs/github-app.md` setup guide explains how self-hosters register their own App: required permissions, events and callback URLs.

**GitHub → Veerify:**

- Webhook route verified with HMAC, handling these events:
  - `issues`: opened, edited, assigned, unassigned, labeled, unlabeled, closed, reopened, deleted, transferred;
  - `issue_comment`: created, edited, deleted;
  - `installation` and `installation_repositories`.
- Processing is idempotent by delivery id. A scheduled reconcile job (every 10 minutes) catches missed deliveries.
- **Routing a new issue:**
  - Among the projects connected to the repo, a project whose label filter matches gets it. If several match, the first by connection order wins, and the others are logged.
  - Otherwise the repo's default project gets it.
  - One task per issue, always: the issue link is unique on (repository id, issue number), and webhook and picker imports insert the link in the same transaction as the task, so the losing import rolls back its task.
- **Auto-import:** an issue creates a task in Backlog the first time it has an assignee who can access the routed project, whether assigned when opened or later. Access follows `project-access.ts`, so in `workspace` access mode that means any org member. The person must have a connected GitHub account to be recognised. The type comes from a `type:*` label and the priority from a `priority:*` label.
- Unassigned issues don't auto-import. They appear in the project's GitHub issues picker.
- An issue assigned to nobody in the project keeps its task, with an "unassigned" badge.
- A deleted or transferred issue keeps its task, with a "broken link" badge.

**Veerify → GitHub (as the acting user):**

- **Create an issue from a task:** pick a repo from the project's connections, defaulting to the last used. Posts title, description (with Veerify mentions turned into `@login` where known) and the `type:*` label, creating the label if it's missing.
- Status, title, description, assignees, type and priority changes are pushed right away, debounced about 3 seconds for text.
- **Comments:**
  - Non-internal comments are created, edited and deleted on GitHub.
  - Internal comments are never sent.
  - Making a synced comment internal deletes it on GitHub, after a confirmation.
  - Making an internal comment public posts it.
- **Deleting a linked task:** after confirmation ("this will close acme/web#142"), close the issue, then soft-delete the task. The link is kept, so it is never re-imported.

**Conflict rule (title, description, assignees, type, priority, open/closed):**

- Compare both sides with the stored snapshot.
- If one side changed, apply it to the other and update the snapshot.
- If both changed to different values, change nothing. Set `task.conflict` with both versions, show a badge and a resolve dialog, and notify the assignees. The resolved value is pushed to both sides.
- Comments use the newest edit (by timestamp) per comment, so when both sides edit the same comment the older edit is dropped. This is an accepted exception to never silently losing an edit: comment conflicts are rare and low-stakes.

**Pick-and-import:** a project page lists open issues from the connected repos, filtered by "assigned to me", "unassigned" and "all", with checkboxes to import into Backlog.

**Rate limits and failures:** outbound calls go through a queue with retry and backoff. A failed push marks the task "pending sync" with the error, and the reconcile job retries.

**Efficient reads, borrowed from T3 Code's PR sync** (pingdotgg/t3code at `31eda1ce`):

- **Source files:**
  - `apps/server/src/orchestration-v2/PullRequestSyncReactor.ts` and `PullRequestWatchReactor.ts`;
  - `packages/source-control-github/src/server/` (`GitHubPullRequestApi.ts`, `pullRequestBatches.graphql`, `gitHubPullRequestJson.ts`, `GitHubQuota.ts`).
- **Where it differs from us:** T3 has no webhooks. It polls from the server because it runs on users' machines. Veerify keeps webhooks as the main path and uses these techniques for the reconcile job, for comments, and for catching up after downtime.
- **Fingerprint first, full read only on change.**
  - For each linked issue, store a cheap fingerprint:
    - `status`: state, title/body `updatedAt`, assignees, labels;
    - `comments`: `comments.totalCount` plus the newest comment `updatedAt`/`lastEditedAt`.
  - Reconciliation fetches only fingerprints. It reads full comments (paged) only when the `comments` fingerprint differs from the stored one.
  - Force a full comment read every 30 minutes for issues with recent activity. T3 found that some edits don't move the counters.
- **Batch with aliased GraphQL:** ask for many issues in one query (`i1: repository(...) { issue(number: N) {...} }`).
  - About 25 per request, a few requests in parallel. T3 measured 4×25 in parallel at ~2.1s against ~5.2s for one batch of 100.
  - Collect requests for ~10ms before sending, and merge a burst of refresh triggers into one queued sweep.
  - A missing or transferred issue fails only its own part of the batch.
- **Read each issue at its own pace:**
  - open and active in the last 30 minutes: every sweep;
  - open but quiet: every 5 minutes;
  - unreadable or not found: every 15 minutes;
  - closed more than 24 hours ago: stop polling (webhooks still apply).
  - Read right away when a task is opened, after we write to the issue, and after a webhook gap.
- **ETags on REST:**
  - send `If-None-Match` and keep the last body per credential + path;
  - a 304 reuses the stored body and doesn't count against the rate limit.
- **Quota guard:**
  - read the `x-ratelimit-*` headers on every response;
  - stop background reads per installation when less than 10% of the quota is left, until the reset time;
  - user-triggered actions still go through.
- **Backoff:**
  - a failed read waits 60s, then doubles each time up to 15 minutes;
  - rate-limit and network errors never drop a link.
- **Single flight and cache:**
  - identical concurrent reads share one call;
  - results are cached for about 60s and invalidated by a per-issue revision we bump on every write.
- **Write only on change:** compare field by field with the snapshot and emit realtime events and notifications only for real differences. A no-op read produces nothing.

## Views (dashboard)

- **Navigation:** Tasks is an item in the project section of the sidebar, like the other tools, with Settings under it (hidden in All projects). My tasks sits under _You_.
- **Board:** per project, with five columns and drag and drop (reuse the feedback kanban's interaction). Cards follow the existing Veerify card style (not a compact Linear-style row): key, type, priority, title, epic chip, due date, assignee avatars, issue number and badges (conflict, pending, unassigned, broken). Filters: epic, assignee, type, priority, product, repo, due. Updates live through realtime.
- **List:** a table grouped by epic, status, priority or assignee, sortable, including Done tasks.
- **Timeline:** tasks with a start and/or due date as bars on a week or month scale, grouped by epic, assignee or project. Drag a bar to move it, drag an edge to change start or due. Tasks without dates are listed beside it to drag on. No dependencies in v1.
- **My tasks** (under _You_ in the sidebar): every task the user can open, across all projects they can access (restricted ones included) plus their personal tasks. It starts filtered to "assigned to me". Filters: assignee (me, anyone, unassigned), project, status, type, due. Group by due date (Overdue, Today, Next 7 days, Later, No due date), project or status.
- **All projects:** choosing All projects in the existing project switcher (Alt+0) shows every accessible project's tasks together, grouped by project. Personal tasks stay in My tasks.
- **Epics:** epics with task counts and a progress bar by status; the epic page shows its tasks.
- **Tasks settings** (`/tasks/settings`, hidden in All projects like Inbox settings): task key, where new tasks start, Done retention, GitHub App and repo routing, sync options and the project's views. Reached from a gear on the Tasks page and a Settings item under Tasks in the sidebar.
- **Task page:** a task opens as a full page (`/tasks/VEER-31`, linkable), not a side panel. It holds the fields (including priority, dates, repeat and follow), description editor, comment thread with the internal toggle, linked feedback posts, the linked Inbox conversation, the GitHub link and sync state. Back returns to the view it came from with its filters.
- **Feedback post:** a "Create task" action and a list of linked tasks.
- **Inbox conversation:** a "Create task" action that prefills the title from the subject, links the conversation, and defaults to a personal task or the conversation's project. The conversation shows its linked tasks.
- **Quick-create:** `N` (or the command palette, #125) opens a dialog with title, project or Personal, type, priority, epic, assignees, product, due date and repeat, plus an "Also create GitHub issue" checkbox.
- Layouts are responsive, so phones use the web app (or the PWA from #124).

## Saved views

- A view saves a scope (one project, All projects, or My tasks), layout, grouping, filters and shown properties.
- Views appear as tabs at the top of the page they belong to: a project's Tasks page, All projects, or My tasks. The first tab is the unsaved default ("All tasks", "All projects", "Assigned to me"). A "+ View" tab saves the current setup. Views are not listed in the sidebar; the command palette can open them.
- Visibility is **Only me** or **Everyone in the workspace**. A shared view is a query, not a list: each viewer only sees tasks they can open, so restricted projects and other people's personal tasks never show. "Me" in a filter means whoever is looking.
- Anyone can change filters on a view for themselves without saving, then Reset or Duplicate it. Only the creator and workspace admins can save changes to, rename, re-share or delete a shared view; everyone else sees "Duplicate to save your own".
- Stored in a new `taskView` table: `id`, `organizationId`, `projectId?` (null for All projects and My tasks scopes), `scope`, `ownerUserId`, `visibility`, `name`, `config` (jsonb: layout, grouping, filters, properties), `position`.

## Personal tasks

Personal tasks live in a built-in **personal space**: the task belongs to a user instead of a project (`task.projectId` null, `task.ownerUserId` set). They are private to that person, including from workspace owners and admins, and never sync to GitHub. (Rejected: a private project per person, which admins could open and which would clutter the project switcher.)

- They show in My tasks and on a Personal page under _You_, and are numbered per user (shown as `ME-12` or similar: builder's call).
- They have status, priority, dates, repeat and reminders, but no assignees, epics, product or people mentions.
- **Moving into a project:** pick the project. The task gets that project's next key, keeps its comments, dates and recurrence, and becomes visible to the project's members. The old key redirects. The per-user counter and the old-key redirect table are builder's decisions in Stage 03.
- **Moving back to personal:** only the task's creator or a project admin, only if it has no GitHub link, and it is confirmed because other people lose access. Assignees and epic are cleared; comments by other people are kept but marked as such.
- Access checks need a personal-task branch next to `project-access.ts`: owner only.

## Dates, recurrence, reminders and following

- **Due dates:** My tasks and any view can group by due (Overdue, Today, Next 7 days, Later, No due date). Overdue shows in red on cards. Dates are calendar dates in the viewer's timezone. Due dates are Veerify-only; GitHub has no issue due date.
- **Recurring tasks:** a repeat rule on a task (daily, weekly on chosen days, monthly, every N days/weeks/months). When it is marked Done, the next occurrence is created as a new task with the next due date (from the due date, or from completion for "N days after done"), the same fields and a link to the previous one. A GitHub-linked task can repeat, but new occurrences are not linked to an issue.
- **Reminders:** a reminder on the due date by default (time from the user's notification settings), plus optional custom ones. The scheduler sends them through `notification` and web push. Done tasks don't remind.
- **Following:** a Follow button on the task page. Followers get notifications for status changes, new non-internal comments (internal ones too if they can see them), and assignment changes. Creator, assignees and people mentioned follow automatically.

## Mentions

- Typing `@` in a comment or description opens a picker of people who can open the task's project. Picking one inserts a mention and notifies them through `notification` (and web push once #124 lands), including in internal comments.
- People without access to the project are not offered. A mention cannot grant access.
- Personal tasks have no people mentions, since nobody else can open them. Moving the task into a project first is the way to involve someone.
- GitHub: when a comment syncs, a mention becomes `@login` for people with a connected GitHub account and plain text otherwise. An `@login` in an incoming GitHub comment becomes a Veerify mention, and a notification, when that login belongs to a project member.
- Stored as structured mention nodes in the markdown (user id), so renames don't break them, with a `taskMention` row per mention for notifications and a future "Mentioned me" filter.

## Designed for agents later

Agents are not in v1. The idea for later: you start an agent by **mentioning it in a comment with what it should do**, the same way you mention a person. There is no separate "assign to agent" step. For example `@T3 fix this and open a PR`, or `@Agent draft a reply to the customer`. A comment that mentions an agent stays internal, so `@T3` never reaches GitHub, where it would ping a GitHub user with that name. The agent answers in the thread, as internal comments by default, and does the work:

- **Code and machines, through T3:** start a T3 thread in a worktree on a linked machine, reply with the thread link, move the task to In progress, link the PR and move to Review, ask in the thread when it needs input.
- **In Veerify** (using the workspace's own AI provider keys): triage suggestions, acceptance criteria and checklists, summaries, grouping similar feedback, and drafts of changelog entries and emails.
- **Guardrails:** agents act at read, draft or act level, set per project. Anything outward-facing (sending email, merging, closing feedback, posting publicly on GitHub) waits for a human click. Every agent action names the person who asked. Agents only see personal tasks when their owner mentions them there.
- **T3 as the bridge to development:** T3 already has threads a human can take over, worktrees, multiple model providers, PR linking and linked machines. Make "agent runner" a general connection so T3 is the first runner, not the only one. How a mention reaches T3 (polling, a webhook to a T3 environment, or via Veerify's MCP server) is still to be checked.

v1 keeps the door open with these hooks:

1. Mentions are stored as structured nodes that can point at something other than a user later (a `kind` on the mention).
2. A task activity log (who changed what, when), not only comments, so agent actions can be shown and audited.
3. A list of external links on a task (T3 thread, PR, email draft) instead of only GitHub fields.
4. Outbound events for task changes and new comments, usable by webhooks and agent runners.
5. `@openapi` docs on every task endpoint, so Veerify's MCP server (`search_api` / `call_api`) reaches them from day one.

## Decisions (2026-12-06)

- Tasks lives in the project section of the sidebar.
- Board cards use the Veerify card style.
- A task opens as a full page.
- Priority: yes, five levels, synced to GitHub as a `priority:*` label.
- Personal tasks: built-in personal space.
- Shared views: creator and workspace admins can change them.
- Timeline: in v1.
- v1 extras: due dates with grouping, recurring tasks, task from Inbox, moving between personal and projects, due-date reminders, following. Deferred: checklists, Overview "Needs you", shared view as default page.

## Notifications

Events go through the existing `notification` table and preferences:

- assigned to a task;
- mentioned in a task comment;
- a sync conflict on a task I'm assigned to;
- an issue imported and assigned to me;
- a due-date reminder;
- activity on a task I follow (status, comments, assignment).

## Left to the builder

- Exact table and column names, indexes and the epic key format.
- Component structure, and whether to share code with the feedback kanban.
- The queue implementation (Redis-backed or Postgres).
- Webhook idempotency storage.
- The markdown-to-GitHub text conversion details.
- Whether one migration removes the old GitHub tables or drops them in a follow-up.
- Test layering beyond the repo's gates.
- The exact keyboard shortcut.
- Splitting the work into PR-sized stages, following the `agent/` branch and plan conventions used for the support platform.
