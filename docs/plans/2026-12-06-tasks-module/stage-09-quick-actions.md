# Stage 09 — Quick actions, bulk edits, mobile gestures and a board on My tasks / All projects

**Goal:** Make everyday task upkeep one tap: tick a task done anywhere it is listed, undo it, select several and
change them at once, and on phones swipe, long-press and pull to refresh. My tasks and All projects get a Board
layout next to List and Timeline.

**Source:** user feedback on My tasks on a phone (2026-12-08): "There should be a simple way to mark a task as done.
We still want board view etc. in My tasks. On mobile, maybe a swipe action for delete/archive and edit?" and the
user's decisions 1–7 below.

**Base:** `main` with the Tasks stack 01A–06C merged. Independent of 07 (GitHub sync) and 08 (labels), which are built
on other branches; shared files (`pages/tasks/mine.vue`, `components/tasks/TaskAllProjects.vue`, `TaskCard.vue`,
`TaskGroupedList.vue`, `pages/tasks/index.vue`) get focused diffs so the later rebases stay small.

**Split:** about 4000 lines without tests, so two stacked PRs split by feature:

- **09A — quick done, undo, bulk select, keyboard, project picker** (`agent/TASKS-09A-quick-actions`, on `main`): the
  restore and bulk endpoints, the assignable-people endpoint, the round Done checkbox on every list and card, the Undo
  toast, select mode with the bulk bar, `X` / `D`, and the Project field in quick-create.
- **09B — board on My tasks / All projects, mobile gestures** (`agent/TASKS-09B-board-mobile`, on 09A): the
  cross-project board, swipe on list rows, the long-press (and "…") action sheet, pull to refresh.

## Decisions

User's decisions (2026-12-08), as given:

1. **Quick done.** A round checkbox on every list row and board card (project board and list, Personal, My tasks,
   All projects, grouped lists, the epic page's task list). One tap moves the task to Done; an Undo toast (5 s)
   restores the previous status and position. Optimistic, rolled back on error.
2. **Swipe on phones (list rows).** Right = Done (with Undo); left = Delete only: a full swipe deletes, with Undo
   that restores the soft-deleted task (new restore endpoint, same permission as delete). Swipes never fight vertical
   scrolling or the board's drag; touch only; `prefers-reduced-motion` respected; the checkbox and the menu are the
   accessible alternatives.
3. **Keyboard.** `X` toggles selection of the focused row or card, `D` marks the selection (or the focused task)
   done. Both are listed in the command palette ("This page"). No clash with `N`, `⌘K`, `Alt+digits`.
4. **Board on My tasks and All projects** next to List and Timeline: columns by status across projects, drag to
   change status (each task's own permissions), a drop never moves a task to another project, a project chip (or
   "Personal") on each card. Saved views store the layout (`board` added for the `all` and `mine` scopes).
5. **Long-press menu on phones** (rows and cards): status, priority, due date (Today / Tomorrow / Next week / pick /
   clear), assignee (project tasks), move to a project or to personal, delete.
6. **Bulk select:** select mode (also via `X`), a bulk bar with status, priority, due date, assignee (only when every
   selected task is in one project) and delete; Undo for status and delete. Server: one bulk endpoint that keeps each
   task's permission check and the space lock and reports per-task failures.
7. **Pull to refresh** on phones for My tasks, All projects and the project board/list.
8. **Project picker in quick-create** (added 2026-12-08, from a screenshot of All projects with "New task" greyed
   out): a Project field in `TaskQuickCreateDialog` listing the projects the user can create tasks in (Tasks on; the
   current workspace's projects on the board and All projects, every workspace's on My tasks, labelled with the
   workspace when the list spans several) plus "Personal". Defaults: the open project; on All projects the most
   recently used project, else the first; on My tasks "Personal". "New task" on All projects is always enabled,
   disabled only when no project can take a task (with the reason shown). Epic and assignees reload for the picked
   project and values it does not have are cleared. `N` and the palette's "New task" open the same dialog.
9. **Compact phone list** (added 2026-12-08, 09B; reference: a phone-width issues list): on phones the task lists of
   My tasks, the project list and All projects fit as many rows as possible. A small header (context line over a bold
   title, search and "+" icons) replaces the page header; views and filters are single rows of pill-shaped chips that
   scroll sideways; each row has the status checkbox in a left gutter, the title on up to two lines with its key in
   muted text, its age top right (`3d`, `2mo`) and one meta line (project or status pill, priority icon, due date,
   small assignee avatars). Rows are full-bleed with hairline dividers. Layout only: the desktop layout and every quick
   action (checkbox, swipes, long press) stay as they are. On phones the "…" button is visually hidden but stays for
   keyboards and screen readers; the header's layout buttons and Epics link become chips in the filter row. There is
   no back arrow: these pages have no parent page.

Builder's calls (recorded here):

- **Unticking a Done task moves it to Todo** (end of the column). Not "its previous open status": that is not stored,
  and Todo is where reopened work belongs. Undo after ticking is different: it puts back the exact status and
  position the task had.
- **Undo is conditional.** An undo sends `expectUpdatedAt` (the `updatedAt` its write returned); a task someone
  changed since (even back to the same status) is skipped with 409 for that task, so Undo never overwrites a later
  edit. The toast then says how many could not be undone.
- **Exact position on undo.** The bulk endpoint accepts `position` together with `status` (the number the task had,
  from the DTO). The task goes back to that slot; equal positions are ordered by number. The public PATCH is
  unchanged.
- **Recurring tasks:** ticking Done creates the next occurrence as before. Undo reopens the task but leaves the next
  occurrence (a task gets at most one next occurrence ever, so ticking it again does not create a second). The toast
  says "Next occurrence created" so this is not a surprise.
- **Undo versions and unconfirmed writes** (from review): every task write moves `updated_at` to a time strictly after
  its previous one (`nextWriteTime`), including transfers and column renumbering, and Undo sends the version its
  write returned (`expectUpdatedAt`), so a task changed since is left as is (409). A bulk request that gets no usable
  answer (no response, 5xx) is not rolled back: its tasks stay locked and are read back until two reads at least 2 s
  apart agree, then shown as saved. A write that lands later than that is not caught; an idempotent request ID that
  replays the original results would close it and is left for later.
- **Restore window: 24 hours.** `POST …/{taskId}/restore` brings back a task of the space deleted in the last 24 hours
  (404 otherwise). It is an undo, not a trash can; a trash page is out of scope. It takes the task **id** (a deleted
  task's key no longer resolves). Delete and restore are recorded in the activity log (`deleted`, `restored`).
- **Bulk endpoint** `POST /api/tasks/bulk`: `{ action: 'update' | 'delete' | 'restore', items: [{ projectId, taskId,
patch? }], patch? }`, at most 100 items. `projectId` is a project id or `personal`. Each item is authorized on its
  own (Tasks access to its project with the tool on, or the caller's own personal space), runs in its own
  transaction under its space lock through the existing services, and is reported as `{ ok: true, task }` or
  `{ ok: false, error: { statusCode, code, message } }`. Items run one after another (ordered, no lock contention
  between them). Notifications and activity are the same as the single-task routes; `tasks.changed` is published
  once per space touched. `assigneeIds` is refused (400) unless every item is in one project. A request that fails
  validation or authentication fails as a whole; per-item failures never do.
- **Assignee choices in cross-project lists:** `GET /api/tasks/projects/{projectId}/assignees` lists the people who
  can be assigned in a project (any member with Tasks access). The existing members route works only in the active
  workspace, and My tasks spans workspaces.
- **Selection** lives in the page, keyed by task id; tasks that leave the list (a filter, view or refresh) drop out of
  it, and it is cleared when the project or All projects changes. Select
  mode turns on with the first selection (checkbox-style toggle shown on hover/focus in the row's key cell, `X`, or
  "Select" in the header). `Esc` clears it.
- **Focus for `X` / `D`:** rows and cards are focusable (`tabindex="0"`, `data-task-id`); the focused task is the one
  holding focus (or containing it). `D` without a selection and without a focused task does nothing.
- **Cross-project board ordering:** inside a column, tasks are ordered by project (in the list's project order,
  personal first) and then by position. A drop computes `beforeId` / `afterId` from the nearest neighbours **of the
  same space** in the target column and calls that task's own move endpoint; the card then settles into its project's
  run of the column. The board reads with `board=1` (each project's Done retention) and pages like the list.
- **Gestures** (`lib/task-gestures.ts`, pure, unit tested): direction locks after 10 px; horizontal only when
  `|dx| > 1.5·|dy|`, else the gesture is left to scrolling for the rest of the touch. Right commits Done past
  `min(120 px, 35 % of the row)`. Left: past 80 px the row stays open on a Delete button; past 60 % of the row a
  release deletes. Long press: 500 ms without moving more than 8 px. Pull to refresh: only from `scrollY = 0`,
  rubber-banded at half the finger distance, commits at 64 px. With `prefers-reduced-motion` rows and the pull
  indicator move without transitions. On the board, cards use Sortable's touch delay (`delay: 200`,
  `delayOnTouchOnly`), and a long press that never moved opens the menu instead of a drag.
- **Action sheet** (`TaskActionsSheet`): a bottom `Sheet` opened by a long press on phones and by a "…" button (and
  right-click) on rows and cards everywhere, so every swipe action has a pointer and keyboard path.
- **Quick-create project picker** (`lib/task-create-target.ts`): choices come from the active workspace's projects
  (`/api/projects/active`, those with `tasksEnabled`) on the board, Personal and All projects, and from the
  `projects` of `/api/tasks/mine` on My tasks. The last project a task was created in is remembered in this browser
  only (`localStorage`, a convenience; it falls back to the first project). The dialog keeps using the `members` and
  `epics` its page passes for that page's own project (`listsProjectId`) and loads `…/epics` and `…/assignees` for
  any other pick; until they arrive nothing project-specific is sent. Statuses are the same five everywhere and labels
  are not on `main`, so only epic and assignees depend on the project. "Personal" is always offered, so on All projects
  (which needs two projects) the button is disabled only while loading, or when no project of the workspace has Tasks
  on ("No project in this workspace has Tasks on"). The palette's "New task" is no longer hidden in All projects.
  Other quick-create callers (task page, Inbox conversation) keep their fixed destination.
- **Shortcut hints:** the palette's "This page" lists "Select task" (`X`), "Mark done" (`D`) and "Clear selection"
  (`Esc`) on every task list page. No new global shortcut.

## Constraints

- Options API only; shadcn-vue components unchanged (`components/ui` untouched); icons through `<Icon>`.
- Every write goes through the existing services (`updateTask`, `moveTaskDetailed`, `softDeleteTask`, the transfer
  services) so the space lock, activity, recurrence, followers and notifications stay in one place.
- No schema change is needed (`task.deleted_at` exists; `task_activity.kind` is free text). Activity kinds `deleted`
  and `restored` are added to `lib/task-activity.ts`.
- Optimistic UI everywhere: the page changes first, keeps the previous task objects, and rolls back the ones the
  server refused (per-item results), with a toast naming how many failed.
- Realtime refetches arriving during an optimistic change wait until it settles (the board's existing
  `movesInFlight` pattern, extended to the cross-project lists).

## Review focus

- Bulk endpoint: per-item authorization (no item can reach a space the caller cannot open, a personal `projectId`
  only ever means the caller's own space), the 100-item cap, `assigneeIds` across projects, per-item error mapping
  (only `createError` errors are reported with their status; anything else is a 500 for that item and is logged).
- Restore: same permission as delete, the 24-hour window, only tasks of the named space, not a live task.
- Undo correctness: `expectUpdatedAt` and `position`; rollback of optimistic state when some items fail.
- Gestures: no accidental deletes while scrolling, no swipe on desktop pointers, board drag and long press do not
  both fire.

## Tasks

### 09A-1 Server: restore, activity kinds

- `server/services/tasks/tasks.ts`: `softDeleteTask(space, id, actorUserId?)` records `deleted`;
  `restoreTask(space, id, actorUserId)` (lock space, row with `deleted_at` within 24 h → clear it, `updatedAt`,
  record `restored`; else 404) → `TaskDto`.
- `server/api/tasks/projects/[projectId]/[taskRef]/restore.post.ts` (`restoreTask`, `@openapi`), auth as delete.
- `lib/task-activity.ts`: kinds `deleted`, `restored` and their sentences.
- Tests: integration (`tests/integration/task-quick-actions.test.ts`): restore brings a task back with its key and
  position; a task deleted 25 h ago is 404; a live task is 404; another space (other project, someone else's
  personal) is 404; activity entries.

### 09A-2 Server: bulk endpoint and assignable people

- `server/utils/task-input.ts`: `bulkTasksSchema` (action, items ≤ 100, patch: status, position (with status),
  priority, dueDate, assigneeIds; per item `expectUpdatedAt`).
- `server/services/tasks/bulk.ts`: `runTaskBulk(actor, input) → { results, spaces }`, `resolveTaskSpaceFor(userId,
projectId)` (personal → own space; project → `requireProjectRole` + `tasksEnabled`, cached per request).
  `updateTask` gains an internal `options: { position?, expectUpdatedAt? }`.
- `server/utils/task-realtime.ts`: `notifyAfterTaskUpdate(...)` extracted from the PATCH route and used by both.
- `server/api/tasks/bulk.post.ts`, `server/api/tasks/projects/[projectId]/assignees.get.ts`; `yarn openapi:generate`.
- Tests: integration: mixed spaces with one inaccessible item (403 for it, others applied); personal item of another
  user is 404; Tasks off → 403 for that item; `assigneeIds` across two projects → 400 for the request; `position`
  restores the slot; `expectUpdatedAt` mismatch → 409 for that item; delete then restore round trip; 101 items → 400.
  Unit: schema (`tests/task-input.test.ts`).

### 09A-3 Client: quick done and Undo

- `lib/task-quick-actions.ts` (pure): `doneToggle(task)`, `undoPatch(before, applied)`, `bulkOutcome(results)`,
  selection helpers (`toggleSelected`, `pruneSelection`), `isTaskShortcut(event, key)`.
- `lib/task-actions-mixin.ts`: `taskBulk(action, tasks, patch, { undo })` with optimistic apply via host hooks
  (`taskActionsApply(list)`, `taskActionsRemove(ids)`, `taskActionsRestore(snapshot)`), the Undo toast, holding back
  refetches while writes are in flight, and selection + keyboard handling.
- `components/tasks/TaskDoneCheck.vue`: round `role="checkbox"` button (`aria-checked`, label "Mark VEER-3 done").
- Wire into `TaskCard`, `TaskGroupedList`, the project list, the epic page list.
- Tests: unit for the helpers; Playwright: tick on the board and list, Undo restores column and order, rollback when
  the server refuses.

### 09A-4 Client: select mode, bulk bar, keyboard

- `components/tasks/TaskBulkBar.vue`: count, status, priority, due (Today / Tomorrow / Next week / date / clear),
  assignee (single-project selections), delete, clear. Sticky at the bottom above the phone tab bar.
- `X`, `D`, `Esc` on the project board/list, Personal, My tasks, All projects; palette "This page" actions.
- Tests: Playwright: select two, set status, Undo; delete two, Undo restores both; `X`/`D` on focused rows.

### 09A-5 Project picker in quick-create

- `lib/task-create-target.ts`: `taskCreateChoices(projects)`, `defaultCreateDestination({ current, choices,
lastUsed, preferPersonal })`, `readLastCreateProject()` / `rememberCreateProject(id)`.
- `TaskQuickCreateDialog`: props `projectChoices`, `listsProjectId`; Project select (`task-create-project`); per-project
  epics and assignees with Retry; drops an epic or assignees the picked project lacks.
- `pages/tasks/index.vue` (board, Personal, All projects) and `pages/tasks/mine.vue`; palette `tasks.new` visible in
  All projects.
- Tests: unit (`tests/task-create-target.test.ts`, `tests/command-actions.test.ts`); Playwright: create from All
  projects into a chosen project; switching project clears an epic the new project does not have.

### 09B-1 Board on My tasks and All projects

- `lib/task-views.ts`: `board` for the `all` and `mine` layouts. `lib/tasks-view.ts`: `crossBoardColumns(tasks,
projects)`, `crossMoveAnchors(column, index)`; `board=1` param for the board on both endpoints (`/api/tasks/mine`
  gains `board`).
- `components/tasks/TaskCrossBoard.vue` (VueDraggable columns, project chip on `TaskCard`).
- Tests: unit for the column/anchor helpers and the view layouts; Playwright: My tasks board drag to Done changes
  status, a saved view keeps Board.

### 09B-2 Swipe, long press, action sheet

- `lib/task-gestures.ts` (pure: `swipeAxis`, `swipeOutcome`, `pullDistance`, `longPressMoved`).
- `components/tasks/TaskSwipeRow.vue` (rows of `TaskGroupedList` and the project list), `TaskActionsSheet.vue`,
  long press on rows and cards, "…" button.
- Tests: unit thresholds; Playwright (390×844, `hasTouch`): swipe right → Done + Undo, swipe left full → deleted +
  Undo, long press opens the sheet and sets priority.

### 09B-4 Compact phone lists

- `components/tasks/TaskRow.vue` (one row markup, restyled below `sm`: status gutter, two-line title with its key, age
  top right, one meta line with project or status, up to two labels, priority, due date, assignees; "…" visually
  hidden but focusable), `components/tasks/TaskMobileHeader.vue`, chip rows in `pages/tasks/mine.vue`,
  `components/tasks/TaskAllProjects.vue`, `pages/tasks/index.vue` and `TaskViewTabs.vue`; full-bleed groups in
  `TaskGroupedList.vue`. `shortAge` in `lib/tasks-view.ts` (unit tested).
- Tests: Playwright at 390×844 (`tests/e2e/tasks-mobile.spec.ts`): a one-line row is at most 62 px and spans the
  screen, the filter chips scroll sideways on one line; the swipe, long-press and select-mode tests run on these rows.

### 09B-3 Pull to refresh

- `components/tasks/TaskPullRefresh.vue` around My tasks, All projects and the project board/list.
- Tests: Playwright: a change made through the API appears after a pull.
