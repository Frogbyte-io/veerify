# Stage 10 — Move a task between projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move a task from one project to another project of the same workspace. It takes the target's next key, the
old key keeps working, and everything that only makes sense in the old project (epic, labels without a match, people
without access) is dropped and said so before and after the move.

**Architecture:** one PR (`agent/TASKS-10-move-projects`, on 08A because labels follow by name). The existing transfer
route (`POST …/{taskRef}/transfer { to }`, Stage 03A) learns `to: <projectId>` for a project task. A read-only twin
(`GET …/{taskRef}/transfer?to=<projectId>`) returns what the move would keep and drop, from the same planning code
the move runs under its locks, so the confirm dialog says exactly what will happen. The task page gets one Move dialog
for project tasks (projects of the workspace plus Personal tasks); a personal task's "Move to project" stays as is.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, vitest (unit + `tests/integration`), Playwright,
Options API page, `components/ui` untouched.

**Spec:** `design.md` (Personal tasks, Keys), `stage-03-personal.md` (transfer rules: redirects, locks, racing writes,
who may move), `stage-08-labels.md` (labels follow by name on a move). Base: the code at 08A (`agent/TASKS-08A-labels`).

## Decisions

### Who may move, and where

- **Same workspace only.** Project → project needs both projects in one workspace; anything else is 400 "Projects
  can only be moved within a workspace". Across workspaces stays possible through Personal (move to personal, then
  into the other workspace's project), as today.
- **Who:** the task's creator or an admin of the source project (the 03A rule for moves to personal), who can also
  open the target project. Tasks must be on in both projects. The creator check runs again under the lock, and the
  target access and Tasks setting are checked again inside the transaction, so a role or setting change that lands
  between the route's check and the move still refuses it (403, nothing changed). Every access decision of the move
  (the mover's, and whether each assignee, follower, mentioned person and reminder owner can open the target) is made
  from one set of share-locked rows: both project rows and the workspace and project memberships of those people
  (`lockAccessSnapshot`). The workspace row is share-locked before them, as a workspace deletion locks it before
  its members and projects, so the two wait for each other instead of deadlocking. Nothing is read again later, so a grant that appears after the lock is not used, and a
  revocation of a row that was used either committed first (and was read) or waits until the move has committed.
- **Linked to GitHub:** refused with 409 "Moves of tasks linked to GitHub are not supported yet" through
  `taskHasGithubLink` (the 03A hook, which Stage 07 now answers from `task_github_issue`); the Move button is hidden on linked tasks; a later stage may allow the
  move (re-route the issue to the target's repository or unlink it), see open question 3.
- `to` equal to the task's own project is 400 "The task is already in this project".

### What moves with the task

| Kept                                                                  | Changed / dropped                                                                    |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| title, description, type, priority, status, start/due dates           | **key**: the target's next number; the old key redirects (`task_key_redirect`)       |
| recurrence rule (next occurrences are created in the target)          | **position**: end of its status column in the target                                 |
| comments (incl. internal ones and other people's), activity, links    | **epic**: cleared (epics are per project)                                            |
| (tasks have no attachments yet; a later attachment table moves as is) | **assignees** who cannot open the target: removed, named in the activity entry       |
| assignees and followers who can open the target                       | **followers** who cannot open the target: removed                                    |
| labels whose name exists in the target (ignoring case; 08A helper)    | **labels** without a match: dropped, named in the activity entry                     |
| mentions as text; mention rows of people who can open the target      | mention rows of people who cannot open the target (the text stays, they get nothing) |
| reminders of people who can open the target                           | unsent reminders of people who cannot open the target                                |
| feedback links whose post belongs to the target project               | other feedback links (posts are per project; in practice all of them today)          |
| the Inbox conversation link if it belongs to the target project and   | otherwise cleared, with an `inbox_unlinked` entry (the 05B / 03A rule)               |
| the mover can open it                                                 |                                                                                      |

Nothing is created in the target (no labels, no epics). People who keep access keep their assignment and follow.

### Keys and redirects

- One `task_key_redirect` row (`projectId` = source, old number). `resolveTaskKey` already follows a project redirect to
  the task's current place, and only for a caller who can open it there, so `VEER-4`, and a link carrying
  `?project=<source>`, open `OPS-12` for target members and stay 404 for people who cannot open the target.
- Numbers are never reused, so a task moved back gets a new number in its first project and both old keys redirect.

### Locks and racing writes

- Both project spaces are locked with `lockTaskSpaces` (sorted keys), so two opposite moves (A → B and B → A) cannot
  deadlock. The task row is re-read under the lock (`lockedTaskRow`), so a move that lost a race is 404.
- Writes that race a move behave as in 03A: every task write takes its space lock and re-reads the task in that space
  (`lockLiveTask`), so a comment or edit queued behind a move lands nowhere (404 "Task not found") instead of
  reaching the task in a project its author may not open. Clients retry through `resolve`, as the task page does.
- The preview takes the same two space locks, so it reads one state of the task (never a task that is half-way into
  a third project) and is 404 when a move got there first.
- **Confirmed losses only:** the preview returns `planToken`, a fingerprint of what would be dropped. The dialog sends
  it back as `expectedPlan`; if the move, planning again under its locks, would drop something else (a target label
  deleted, someone's access removed), it answers 409 `MOVE_PLAN_CHANGED` with the new plan and changes nothing. API
  callers that send no `expectedPlan` get the move as planned at that moment.
- **Repeating tasks:** a next occurrence created in the target restores mention rows only for people who can open it,
  so the move's removals stay removed. A completed occurrence that already has a successor keeps its link to it
  (`previousTaskId` across projects): the series continues in the source and the moved occurrence never spawns a
  second one (one successor per task, ever). If the source project is then deleted, the successor goes with it, and
  completing the moved occurrence again starts the series anew in its new project: accepted, the old series is gone.
- Task data read through a project shows only assignees of tasks still in that project, so a read that raced a move
  never shows the new project's assignees (labels already worked this way).

### Activity, realtime, notifications

- Activity `moved_to_project` (the 03A kind) with `fromProjectId`, `fromProject` and `toProject` (names at the time),
  plus `droppedAssignees` (user ids) with `droppedAssigneeNames` (they are not in the target's member list to name them
  later), `droppedLabels` (names), `epicCleared`, `droppedFeedback` (count) when non-empty.
  Text: `moved it from Veerify (VEER-4) to Ops (OPS-12), unassigning Ann, removing the epic and dropping the labels "ui"`.
- History stays, but feedback entries (`feedback_linked` / `feedback_unlinked`) about a post of another project are
  returned as `{ otherProject: true }` in the activity of a project task ("linked a feedback post of another
  project"), and in a personal task for posts of projects its owner cannot open (a task can reach Personal from a
  project it was moved into), so people of the new project do not read the titles of posts they may not be able to open. Comments
  stay as written (decided: they are the task's history).
- The follower list of a task is read through the space the caller was authorized for, like comments and activity,
  so a request that raced a move shows nothing of the new project.
- Realtime `tasks.changed` on both projects.
- **Nobody is notified** by a move. People who lose access lose it silently (as with moves to personal); people who keep
  it see the move in the activity log and the board. See open question 2.

### API

- `POST /api/tasks/projects/{projectId}/{taskRef}/transfer { to }`: `to` = a project id now also works for a project
  task. Errors: 400 other workspace / same project, 403 not creator or admin / no access to target / Tasks off there,
  404, 409 GitHub link.
- `GET /api/tasks/projects/{projectId}/{taskRef}/transfer?to=<projectId>`: the same checks, then
  `{ taskKey, from: { id, name }, to: { id, name, key }, epic: { id, title } | null, droppedAssignees: [{ id, name }],
droppedFollowers: [{ id, name }], keptLabels: string[], droppedLabels: string[], droppedFeedback: [{ id, title }],
inboxUnlinked: boolean, droppedMentions: number, droppedReminders: number, planToken }`. Mentions and reminders
  are counts (reminder owners and times are private); the token covers whose and which. Nothing is written; for a target that never used Tasks, `to.key` is `null` (the move creates its settings inside the transaction, only after the checks and the `expectedPlan` comparison). Personal tasks and `to: personal` are 400 here (their dialogs already
  state the fixed rules).

### UI

- Project task page: the header button **Move** (creator or project admin) opens one dialog: a select with the other
  projects of the workspace that have Tasks on and that the user can open, plus **Personal tasks**. Choosing a project
  loads the preview and lists what will be dropped (epic, assignees and followers without access, unmatched labels,
  feedback links, the Inbox link), or says "Everything comes along." Choosing Personal shows the 03B warning. If the
  project list cannot load, the dialog shows the error with Retry and chooses nothing (Personal stays an explicit
  pick). A 409 `MOVE_PLAN_CHANGED` replaces the preview with the new plan to confirm again.
- The palette keeps "Move to personal" (opens the dialog with Personal chosen) and adds "Move to project".
- A personal task's "Move to project" (every workspace) is unchanged.
- Later (note only): Stage 09's long-press and bulk menus get "Move to project…" using the same preview per task.

## Global Constraints

- `createError()` with `createErrorResponse(ErrorCode.X, msg)`; success bodies via `createSuccessResponse`.
- `@openapi` on both route files, then `yarn openapi:generate`; `yarn openapi:check` passes. No schema change.
- Options API only; `<Skeleton>` while loading; `components/ui` untouched; the workflow in Playwright.
- Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Nobody can move a task they could not move to personal, into a project they cannot open, with Tasks off on either
   side, or into another workspace; a refused move changes nothing → integration + route tests.
2. After a move no row of the task points at the source project's world for people without target access: no
   assignee, follower, mention or reminder row of theirs, no epic, no source label, no source feedback link → integration.
3. The old key and `?project=<source>` links redirect only for people who can open the target → integration.
4. A comment or edit queued behind a move is 404 and writes nothing; two opposite moves of two tasks in `Promise.all`
   both finish → integration with `raceBehindLock`.
5. The preview and the move agree (same planning function) → integration compares them.

### Task 1: Planning and the move (service)

**Files:** `server/services/tasks/transfer.ts`, `server/services/tasks/labels.ts`, `lib/task-activity.ts`,
`tests/integration/task-transfer-projects.test.ts`, `tests/task-activity.test.ts`, `tests/tasks-labels-match.test.ts`.

- [ ] `matchLabelsByName(current, targets)` (pure, `labels.ts`), used by `relabelForMove` and `previewRelabelForMove`.
- [ ] `planProjectMove(tx, task, target, moverId)` → kept/dropped sets; `previewProjectMove` and
      `transferBetweenProjects(fromProjectId, taskId, target, actor)`.
- [ ] `describeTaskActivity` for the project-to-project form of `moved_to_project`.
- [ ] Integration: permissions, key + redirect (+ `?project=`), kept/dropped, labels by name, preview = move, racing
      comment and edit, opposite moves, other workspace refused, target access revoked mid-flight.

### Task 2: Routes

- [ ] `transfer.post.ts`: project → project branch (same workspace, Tasks on, target access); publishes on both.
- [ ] `transfer.get.ts`: the preview. `@openapi` for both; `yarn openapi:generate`. Route unit tests.

### Task 3: UI and Playwright

- [ ] Task page Move dialog with the preview; palette commands.
- [ ] `tests/e2e/tasks-move-projects.spec.ts`: move from the task page through the confirm dialog (drops listed), the
      old key redirects, labels follow by name; existing personal move spec uses the new dialog.

## Open questions (recommendations)

1. **Should project members who are not the creator be able to move?** Recommendation: no, keep the 03A rule (creator
   or project admin). Moving changes who can see the task; that is an admin-level decision for other people's tasks.
2. **Notify people who lose access?** Recommendation: no. They could not open the notification's link anyway, and the
   activity entry names removed assignees. Revisit if teams report "my task vanished".
3. **GitHub-linked tasks** (after Stage 07): recommendation: allow the move when the target project is connected to the
   same repository (keep the link, re-route), otherwise refuse with "Unlink the GitHub issue first". Until decided, refused.
4. **Bring an epic along by name?** Recommendation: no for now (epics carry progress and order per project); revisit
   alongside bulk moves in Stage 09, where moving a whole epic may be the real need.
5. **Cross-workspace project → project in one step?** Recommendation: no; the two-step route through Personal makes the
   loss of every member-bound field explicit.
