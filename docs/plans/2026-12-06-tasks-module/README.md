# Tasks module — Plan Index

**Goal:** A task module in Veerify for small teams: board, list, timeline, My tasks, saved views,
personal tasks, epics, per-project keys (`VEER-31`) and two-way GitHub issue sync.

**Created:** December 6, 2026

**Read `design.md` first.** It is the approved design: data model, sync rules and every decision made
while designing (see its "Decisions (2026-12-06)" section). Stage docs assume it and do not re-argue it.

---

## How this program ships

- **Base branch: `main`.** Each stage is one or more PRs. Each PR is cut from the previous stage's
  branch until that one merges, so PRs stack; rebase onto `main` once the one below merges.
- **Branch names:** `agent/TASKS-<stage>-<slug>`, for example `agent/TASKS-01A-core-api`.
- **Every PR is reviewed with sol-loop** (an outside model reviews the diff in rounds) before it is
  opened, and its description says so.
- **Gates:** `yarn harness:verify` must pass. UI changes need Playwright coverage (`.agents/CLAUDE.md`).
- **Detailed plans are written per stage, when the stage starts**, against the code as it is then.
  Later stages below are outlines on purpose: their exact files depend on what earlier stages ship.

## Stage map

| Stage | Title                                                                                          | Depends on    | Plan                                                   | Status                    |
| ----- | ---------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------ | ------------------------- |
| 01A   | Core data and API: module toggle, `task` tables, keys, CRUD, settings API                      | —             | [stage-01a-core-api.md](stage-01a-core-api.md)         | PR #129                   |
| 01B   | Core UI: sidebar, board, list, task page, quick-create (`N`), settings page                    | 01A           | [stage-01b-core-ui.md](stage-01b-core-ui.md)           | PR #132                   |
| 02A   | Epics, comments, `@` mentions, feedback links, activity log, links — server                    | 01B           | [stage-02-collab.md](stage-02-collab.md)               | PR #134                   |
| 02B   | Epics, comments, `@` mentions, feedback links, activity log, links — UI                        | 02A           | [stage-02-collab.md](stage-02-collab.md)               | PR #136                   |
| 03A   | Personal space, My tasks, All projects, moving tasks — server                                  | 02            | [stage-03-personal.md](stage-03-personal.md)           | PR #137                   |
| 03B   | Personal space, My tasks, All projects, moving tasks — UI                                      | 03A           | [stage-03-personal.md](stage-03-personal.md)           | PR #138                   |
| 04A   | Saved views: table, access, routes, tabs on three pages                                        | 03B           | [stage-04-views.md](stage-04-views.md)                 | PR #139                   |
| 04B   | Timeline: start and due dates, timeline layout with drag and resize                            | 04A           | [stage-04-views.md](stage-04-views.md)                 | PR #140                   |
| 05A   | Due dates in the UI and due grouping, following, due-date reminders                            | 04B           | [stage-05-extras.md](stage-05-extras.md)               | PR #142                   |
| 05B   | Recurring tasks, custom reminders, task from an Inbox conversation                             | 05A           | [stage-05-extras.md](stage-05-extras.md)               | Active                    |
| 06A   | GitHub App: config, installations (verified install flow), webhook receiver                    | 05B           | [stage-06-github-app.md](stage-06-github-app.md)       | PR #145                   |
| 06B   | GitHub App: repo connections per project, issue routing                                        | 06A           | [stage-06-github-app.md](stage-06-github-app.md)       | PR #146                   |
| 06C   | GitHub App: login on the App, encrypted tokens, Connected accounts                             | 06B           | [stage-06-github-app.md](stage-06-github-app.md)       | PR #150                   |
| 07A   | GitHub sync: inbound issue and comment webhooks → tasks, snapshot, badges                      | 02, 06C       | [stage-07-github-sync.md](stage-07-github-sync.md)     | Active                    |
| 07B   | GitHub sync: outbox worker, outbound pushes, create issue, conflicts and resolve dialog        | 07A           | [stage-07-github-sync.md](stage-07-github-sync.md)     | Active                    |
| 07B2  | GitHub sync: reconcile job and since sweep, installation lifecycle hardening                   | 07B           | [stage-07-github-sync.md](stage-07-github-sync.md)     | Active                    |
| 07C   | GitHub sync: import picker, feedback → task + issue or issue only on the App, legacy migration | 07B2          | [stage-07-github-sync.md](stage-07-github-sync.md)     | Planned                   |
| 07D   | GitHub sync: remove the old feedback GitHub integration and `GITHUB_CLIENT_*`                  | 07C           | [stage-07-github-sync.md](stage-07-github-sync.md)     | Done (#186, no migration) |
| 08A   | Tasks labels: per-project labels, chips, picker, `labels` filter and group by label in views   | 05B           | [stage-08-labels.md](stage-08-labels.md)               | Active                    |
| 08B   | GitHub label mapping: per-repository mapping, two-way label sync, `label` webhook              | 07B, 07C, 08A | [stage-08-labels.md](stage-08-labels.md)               | Planned                   |
| 09A   | Quick done, Undo, bulk select and edits, `X`/`D` shortcuts, project picker in quick-create     | 06C           | [stage-09-quick-actions.md](stage-09-quick-actions.md) | Active                    |
| 09B   | Board on My tasks / All projects, swipe, long-press menu, pull to refresh, compact phone lists | 09A           | [stage-09-quick-actions.md](stage-09-quick-actions.md) | Active                    |
| 10    | Move a task between projects of a workspace: new key + redirect, preview of what is dropped    | 08A           | [stage-10-move-projects.md](stage-10-move-projects.md) | Active                    |
| 11A   | One page: one view config, built-in views, list endpoint, No project, assignee deltas          | 09B, 10       | [stage-11-one-page.md](stage-11-one-page.md)           | Active                    |
| 11B   | One page: saved views migrated to one kind, `/tasks` with views, layouts, old URLs redirected  | 11A           | [stage-11-one-page.md](stage-11-one-page.md)           | Planned                   |
| 11C   | One page: People board (assign by moving cards), task detail panel / full screen, Mark done    | 11B           | [stage-11-one-page.md](stage-11-one-page.md)           | Planned                   |
| 11D   | One page: description-first New task, first-sentence and AI titles on the workspace's key      | 11C           | [stage-11-one-page.md](stage-11-one-page.md)           | Planned                   |

**First usable product is 01B**: a team can run a board per project. **02 makes it a team tool**
(comments, mentions). **07 is the differentiator** next to Veerify's feedback.

**08A has no GitHub dependency** and can be built alongside Stage 07, cut from `main` when it starts. **08B needs 07B**
(the outbox; 08B adds the `issue_labels` op kind), **07C** (the Repository settings dialog the mapping lives in) **and 08A**
(the labels it maps to).

## Open follow-ups

- **Dev-server stall in parallel e2e runs** (found 2026-12-07, not pinned down): with all seven Tasks spec files in
  parallel (7 workers) against `yarn dev`, a first page load took about 46 s (each of a few hundred unbundled modules
  served in 3-6 s), and some pages never finished loading within 120 s, e.g. a pending `/api/dashboard/bootstrap`
  request. The production build passes the same runs, so for now full parallel runs use it and `yarn dev` runs use
  `--workers=2` (`docs/agent/workflows.md`). Next step: a trace of a fully stuck page to see which request hangs.

## Stage outlines

**01B — Core UI.** Tasks item in the project section of `lib/sidebar-nav.ts` with a Settings sub-item
(hidden in All projects, like Inbox settings). `/tasks`: board (five columns, drag and drop, Veerify card
style) and list (sortable table incl. Done), filters for assignee, type, priority. `/tasks/[key]`: full
task page with Back to the originating view. Quick-create dialog on `N` and a "New task" button on task
pages (no header button). `/tasks/settings`: key, Done retention. Live updates through realtime.

**02 — Collaboration.** `epic` table and pages with progress; `taskComment` with the internal toggle;
`@` mentions as structured nodes plus `taskMention` and notifications; `taskFeedbackLink` with
"Create task" on a feedback post and "mark linked feedback completed" on Done; a task activity log and a
list of external links on a task (agent hooks 2 and 3 in `design.md`).

**03 — Personal and cross-project.** `task.projectId` nullable plus `ownerUserId` with a check
constraint; personal-task access branch; Personal page; My tasks across every accessible project;
All projects (Alt+0) grouped by project; move between personal and projects with key redirects.

**04 — Views.** `taskView` table, view tabs on project Tasks, All projects and My tasks; Only me /
Everyone in the workspace; creator and admins edit; Timeline layout with drag to move and resize. Ships as 04A (saved views)
and 04B (start and due dates, Timeline).

**05 — Time.** Builds on the start and due dates 04B adds (columns, API fields, task page inputs): due grouping
and due-date display in lists, recurrence rules creating the next
occurrence on Done, `taskReminder` sent by the scheduler, `taskFollower` and follow notifications,
"Create task" on an Inbox conversation. Ships as 05A (due dates in the UI, following, due-date reminders) and 05B
(recurrence, custom reminders, task from Inbox).

**06 — GitHub App.** Sign-in moves off the old OAuth app (which, with `GITHUB_CLIENT_*`, stays through Stage 07 for
the feedback GitHub integration); App env and
`docs/github-app.md`; "Sign in with GitHub" on the App's OAuth client with encrypted tokens;
installation and `githubRepoConnection` settings in `/tasks/settings`. Ships as 06A (config, verified installs,
webhook receiver), 06B (repo connections, routing) and 06C (login on the App, encrypted tokens).

**07 — Sync.** Ships as 07A (`issues` / `issue_comment` webhooks → tasks and comments, the link and snapshot
tables, auto-import, badges), 07B (outbound pushes as the acting user through an outbox, conflict detection and
resolve dialog, create issue), 07B2 (the reconcile job and since sweep from `design.md`, installation lifecycle
hardening), 07C (pick-and-import page, feedback → task + issue on
the App, migrating the old feedback integration's settings and links) and 07D (removing the old integration and
`GITHUB_CLIENT_*` once the legacy report is empty or the user accepts what it lists; user decision 2026-12-08).
Removed in 07D (#186): with no customers yet, the old integration went without a migration.

**08 — Labels.** 08A: Tasks labels per project (name + colour), chips, a picker on the task page and in quick-create,
a `labels` filter saved in views and group by label. 08B: a per-repository GitHub label ↔ Tasks label mapping in the
Repository settings dialog, two-way for linked issues (only mapped labels), renames and deletes through the `label`
webhook (decided 2026-12-08).

**11 — One Tasks page.** `/tasks` becomes the only place: views (built-in My tasks and All tasks, plus saved views of
one kind) decide what shows, project is a filter (Personal, No project, each project). Adds the People board, a task
detail panel, description-first New task with AI titles, and No project as a hidden workspace project (decided
2026-12-09).
