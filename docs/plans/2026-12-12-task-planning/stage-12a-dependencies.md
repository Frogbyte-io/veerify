# Stage 12A — Dependencies and Waiting Implementation Plan

**Goal:** tasks can need other tasks ("Needs" / "Unlocks"). An open, not-started task is **Blocked** while any task it
needs is open and **Ready** otherwise; both are computed, never stored. Rows and cards say "Ready · unlocks N" or
"Needs KEY +n"; completing a task says what it made ready. A new **Waiting** status holds a reason and a back-on date;
the task returns to To do by itself on that date and its assignees are told. A Waiting built-in view lists them. Agents
get `set_task_dependencies` (with `dry_run`) and `list_ready_tasks`, and every task response carries `needs`,
`unlocks` and `readiness`.

**Issue:** #256. **Program plan:** `README.md` in this folder (decisions 3 and 4, outline 12A). **Spec:** the agreed
mock (`derive()`, `unlocks()`, `openDeps()`, `stateChips()`, the Dependencies section of the task sheet, the Waiting
box, group and view).

**Architecture:** two stacked PRs (the stage is over the ~3000-line limit):

- **12A-1 — Server** (`agent/TASKS-12A-dependencies`, PR into `main`): schema + migration, the dependency service
  (add / remove / set with cycle check, batched loader), DTO fields, readiness filter, Waiting fields and the wake job,
  routes + OpenAPI, the personal-key MCP tools and `get_task` / `list_my_tasks` fields on the OAuth connection, docs.
- **12A-2 — UI** (`agent/TASKS-12A-dependencies-ui`, stacked on 12A-1): Dependencies section in the task panel and
  full view, chips on rows and cards, completion toast, Waiting dialog / box / chip / board column, Waiting built-in
  view and the readiness filter chip, Playwright.

Later stages reuse the service: 12E (My focus groups Ready / Blocked / Waiting; "someone is waiting on you"), 12G (map
arrows), 12I (AI proposes dependencies, applied through `setTaskDependencies`).

---

## Data model

### `task_dependency` (new, `server/database/schema/tasks.ts`)

| Column               | Type                                    | Notes                                  |
| -------------------- | --------------------------------------- | -------------------------------------- |
| `task_id`            | text, FK → `task.id` on delete cascade  | the task that needs                    |
| `needs_task_id`      | text, FK → `task.id` on delete cascade  | the task it needs (must be done first) |
| `created_by_user_id` | text, FK → `user.id` on delete set null |                                        |
| `created_at`         | timestamp                               |                                        |

Primary key `(task_id, needs_task_id)` (the unique pair), index on `needs_task_id` (unlocks), check
`task_id <> needs_task_id` (no self-link).

### Waiting on `task`

- `status` check gains `'waiting'` (`TASK_STATUSES` = backlog, todo, in_progress, **waiting**, review, done: the board
  column sits after In progress, as in the mock's status menu).
- `waiting_reason text` (≤ 200 characters, trimmed; optional), `waiting_until date` (optional, `YYYY-MM-DD`),
  `waiting_since timestamp` (set when the task enters Waiting).
- The three fields mean something only while `status = 'waiting'`. Every writer of ours clears them when a task leaves
  Waiting (update, move, bulk, wake job); writers that never set Waiting (GitHub sync, conflict resolution) can leave
  stale values, so readers never show them for another status (the DTO's `waiting` is null then). No DB check, on
  purpose: it would make every status writer (GitHub inbound, imports) a place that can fail.
- Index `task_waiting_until_idx` on `(waiting_until)` where `status = 'waiting' and deleted_at is null` for the job.

### `task_view_builtin`

Check `task_view_builtin_key_check` gains `'waiting'` (the Waiting built-in view can be adjusted like My tasks / All
tasks).

One migration (`yarn db:generate`).

---

## Rules

### Who may link what

- Both tasks live (not deleted). A project task needs / unlocks only tasks of projects **in the same workspace**; a
  personal task only the owner's own personal tasks. A project task and a personal task are never linked.
- The actor must be able to open both tasks now: project access with Tasks on (read on share-locked rows,
  `lockAccessSnapshot`), or their own personal space. Any project member may link (like labels and links).
- No self-link, no duplicates (adding an existing pair is a no-op that answers `unchanged`), **no cycles**: adding
  `A needs B` is refused (409 `DEPENDENCY_CYCLE`, with the path) when `B` already reaches `A` through needs.
- At most 50 needs per task (400).

### Locking (no cycle can slip in under concurrency)

A dependency write takes the space locks of every task it touches (`lockTaskSpaces`, sorted, the order every task
writer uses) and then one advisory lock per workspace (`task-deps:<organizationId>`, personal:
`task-deps:user:<userId>`). The workspace lock serialises every dependency write of a workspace, so the cycle check
always sees every committed edge (space locks alone cannot: a cycle through four projects can be closed by two writes
that share no project). Dependency writes are rare, so one lock per workspace costs nothing. Removing edges never
creates a cycle; transfers drop edges under their space locks without the workspace lock.

### Readiness (computed)

`readiness` on a task:

| status                                                                   | any **open** need (live, not done) | readiness |
| ------------------------------------------------------------------------ | ---------------------------------- | --------- |
| `todo`                                                                   | no                                 | `ready`   |
| `todo`, `backlog`                                                        | yes                                | `blocked` |
| `backlog` without open needs, `in_progress`, `waiting`, `review`, `done` | —                                  | `null`    |

This follows the mock's `derive()`: a Backlog task is not "Ready" (it was not planned), but it is Blocked when it needs
an open task. Deleted tasks count as gone (neither block nor show); restoring brings their links back.

### Moves and deletes (Stage 10 rules)

- **Move between projects of the same workspace:** links are kept (both tasks are still in the workspace).
- **Project → personal, personal → project:** every link of the task is dropped (a personal task links only to the
  owner's personal tasks) and the activity records how many (`dependencies_dropped`). These moves have no preview
  (only moves between projects do), so nothing else changes.
- **Delete (soft):** links stay; the deleted task is ignored until it is restored (Undo) or purged (rows cascade).

### What a viewer sees

`needs` / `unlocks` list the linked tasks the viewer can open now. A linked task in another project the viewer cannot
open is not listed; `needsHidden` counts open needs that are not listed, so "Blocked" still explains itself ("Needs a
task you can't open"). Readiness always counts every need.

### Waiting

- Entering Waiting (`status: 'waiting'` in an update, a move or a bulk update) takes `waitingReason` and
  `waitingUntil` (both optional; sent with any status they are refused unless the result is Waiting). `waiting_since`
  is set on entry and kept while the reason or date change.
- Leaving Waiting by any write clears the three fields.
- **Wake job** (`tasks:waiting-wake` pass inside the existing `tasks:due-reminders` job, every 5 minutes): tasks
  with `status = 'waiting'` and `waiting_until <= today (UTC)` move to the end of To do under their space lock (re-read
  there), with activity `status_changed` (actor none, `data.reason = 'waiting_back'`), realtime, and a
  `task_waiting_back` notification to each assignee (the owner for a personal task, followers while nobody is
  assigned), gated by the "Due date reminders" preference (`taskDueReminders`; no new row). Recipients must still open
  the task. GitHub: waiting is open, so nothing is pushed.
- UTC on purpose: waiting dates are calendar days without a person attached; a day boundary per assignee would wake
  the same task at several times.

---

## Server API

### Service — `server/services/tasks/dependencies.ts` (new)

```ts
export type TaskDependencyRef = {
  id: string
  key: string
  title: string
  status: TaskStatus
  projectId: string | null
  /** The linked task's own readiness (for "now ready" after completing). */
  readiness: TaskReadiness
}
export type TaskDependencyInfo = {
  needs: TaskDependencyRef[]
  unlocks: TaskDependencyRef[]
  needsHidden: number
  readiness: TaskReadiness
}

/** Batched: 3–4 queries for any number of tasks (needs, unlocks, keys, access). */
export async function dependencyInfoOfTasks(
  rows: TaskRow[],
  viewerUserId?: string | null
): Promise<Map<string, TaskDependencyInfo>>

export function readinessOf(status: TaskStatus, openNeeds: number): TaskReadiness // pure, in lib/task-dependencies.ts

export type DependencyChange = { taskId: string; needsTaskId: string }
export async function setTaskDependencies(
  actorUserId: string,
  input: {
    scope: { organizationId: string } | { personalOwnerId: string }
    add?: DependencyChange[]
    remove?: DependencyChange[]
    dryRun?: boolean
  }
): Promise<{
  results: Array<
    DependencyChange & {
      action: 'add' | 'remove'
      outcome: 'added' | 'removed' | 'unchanged' | 'refused'
      error?: { code: string; message: string }
    }
  >
  applied: boolean
}>
export async function addTaskDependency(actorUserId, taskId, needsTaskId, scope) // wrappers that throw createError
export async function removeTaskDependency(actorUserId, taskId, needsTaskId, scope)
export async function dropTaskDependencies(tx, taskId) // transfer
```

- `setTaskDependencies` applies removals first, then additions, in one transaction; each change is checked on its own
  (results per change). With `dryRun` it runs every check (cycles included, against the graph as it would be after the
  earlier changes of the same call) and rolls back. A change that is refused does not stop the others.
- Cycle check: breadth-first over `needs` from the new need, in the database (`with recursive`, bounded by the
  workspace's edges), returning the path for the error message.
- Pure helpers (`lib/task-dependencies.ts`, shared with the UI): `readinessOf`, `dependencyChip` ("Ready · unlocks 2",
  "Needs VEER-3 +1"), `nowReadyAfter`.

### DTO (`server/services/tasks/tasks.ts`, additive)

`TaskDto` gains `needs`, `unlocks`, `needsHidden`, `readiness` and `waiting: { reason: string | null; until: string |
null; since: string } | null`. `toDtos` calls `dependencyInfoOfTasks` once per batch (no N+1). `getTask`, `listTasks`,
`listTasksAcross`, `taskToDto`, `updateTask`, `moveTask` and `restoreTask` pass the viewer (the actor / the session
user) so cross-project refs are filtered per viewer.

### Filters

- `GET /api/tasks/list` and `/api/tasks/counts` take `readiness=ready|blocked` (the view config field `readiness`,
  `lib/task-view-config.ts`). SQL: `exists` / `not exists` over `task_dependency` joined to live, open needs.
- `listTasks` (project board) takes `readiness` too.

### Routes

| Route                                                                                     | Who                                                                                                            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------- |
| `GET /api/tasks/projects/[projectId]/[taskRef]/dependencies`                              | who can open the task: `{ needs, unlocks, needsHidden, readiness }`                                            |
| `POST /api/tasks/projects/[projectId]/[taskRef]/dependencies`                             | `{ needs: ref }` or `{ unlocks: ref }` (id or key; key looked up in the task's workspace, `ME-n` for personal) |
| `DELETE /api/tasks/projects/[projectId]/[taskRef]/dependencies/[otherRef]?direction=needs | unlocks`                                                                                                       | as POST |
| `POST /api/tasks/dependencies`                                                            | bulk set in the active workspace (and Personal): `{ add, remove, dryRun }`, per-change results                 |

All take personal keys (agents), publish `publishTasksChanged` for every touched space after commit, and record
`dependency_added` / `dependency_removed` activity on the task that needs (`lib/task-activity.ts`).

`PATCH …/[taskRef]`, `POST …/move` and `POST /api/tasks/bulk` accept `waitingReason` / `waitingUntil`.

### MCP

- Personal-key MCP (`server/mcp/tools/tasks.ts`, new): `set_task_dependencies` (`add` / `remove` lists of
  `{ task, needs }` keys, `dry_run`), `list_ready_tasks` (`project`, `assignee` me / anyone / none, `limit`; calls
  `/api/tasks/list?readiness=ready`). Both go through the API bridge like the other tools.
- OAuth connection: `get_task` returns `needs`, `unlocks`, `ready`, `waiting`; `list_my_tasks` summaries carry
  `readiness`. No new write tool on the connection (dependencies are a planning action for agents with a key; 12I may
  add it there).
- `docs/mcp.md`: both tools and a "work through ready tasks" recipe.

### OpenAPI

New routes documented; `status` enums gain `waiting` everywhere they are listed; `yarn openapi:generate`.

---

## UI (12A-2)

- **Task panel / sheet (after user feedback, decision 18):** title, then the description (rendered, clamped to six
  lines with Show more, `TaskDescriptionClamp`), then the fields. Dependencies are two rows in the fields grid like
  Labels: "Needs" and "Unlocks", each a wrap of small chips (status icon, key, title truncated at 180px, full title as
  tooltip, × on hover / focus, always on touch screens; click opens the task) plus a "+" chip that opens the picker
  (`TaskDependencyPicker`: an "It needs / It unlocks" switch on top, starting on the row's side; tasks of the
  workspace by key or title, personal only for personal tasks). A side without links has no row; a task without any
  shows one "Dependencies" row with "+ Dependency". Tasks in projects the viewer cannot open show as a "+N hidden"
  chip in Needs. Cycle errors are shown as a toast.
- **Full task page:** the description stays under the title in the main column; the same chip rows sit in the
  sidebar under Labels (stacked layout).
- **Status field:** shows " · Ready" / " · Blocked" after the status.
- **Chips** on rows (`TaskRow`) and cards (`TaskCard`): `Ready · unlocks N` (primary soft), `Needs KEY +n` (dashed),
  Waiting `reason · back 18 Dec` (clock icon).
- **Completion toast** (Mark done in the panel, the row's done check, bulk Done, board drag into Done): `KEY done ·
KEY2, KEY3 now ready` from the response's `unlocks` with readiness `ready`.
- **Waiting:** choosing Waiting anywhere (status menu, board drop into the Waiting column, bulk) opens
  `TaskWaitingDialog` (reason, back-on date with quick picks +3 days / next week / +2 weeks; Save, Cancel); the panel
  shows a Waiting box ("Waiting since …", reason, "Comes back to To do on …", buttons "It arrived" → To do, "Change
  date"). Status icon for Waiting (clock-like), colour token `--task-waiting`.
- **Waiting built-in view** (`waiting`: status Waiting, any assignee, List, sorted by due) in the views column with its
  count; the readiness filter chip (Ready / Blocked) in the filter row.
- Playwright `tests/e2e/tasks-dependencies.spec.ts` (desktop 1280 + phone 390): link two tasks, see Blocked / Ready
  chips, complete the need and see the toast, cycle refused, Waiting with date and the Waiting view.

---

## Tests

- Unit: `lib/task-dependencies.ts` (readiness table, chips, now-ready), view config (readiness field, waiting built-in),
  input schemas (waiting fields only with Waiting).
- Integration (`tests/integration/task-dependencies.test.ts`): add / remove / duplicates / self / cycle (direct and
  through three tasks) / cross-workspace refused / personal ↔ project refused / access (restricted project) / dry run
  changes nothing / bulk results / readiness on DTOs and list filter / hidden needs / move between projects keeps,
  to personal drops / delete hides and restore brings back / concurrent cycle (two writes in parallel, one refused).
- Integration (`task-waiting.test.ts`): enter / change / leave Waiting clears fields; wake job moves due tasks to To do,
  notifies assignees once, skips moved / deleted / changed tasks.
- MCP: tool list and `set_task_dependencies` dry run through the bridge (unit, as existing MCP tool tests).

---

## Decisions made without the user

1. **Backlog is never "Ready".** The README says readiness is null only for in progress, review, waiting and done; the
   mock's `derive()` shows a Backlog task without open needs as Backlog, not Ready. The mock wins: Ready = To do with no
   open needs; Blocked = To do or Backlog with an open need.
2. **Cross-project links are filtered per viewer**, with `needsHidden` so Blocked still explains itself; readiness
   counts every need.
3. **One advisory lock per workspace for dependency writes** (see Locking), instead of a graph lock per task.
4. **Waiting fields have no DB check**; writers clear them, readers ignore them outside Waiting.
5. **Waiting wakes on the UTC date**, as a pass of the existing 5-minute `tasks:due-reminders` job (no new cron
   entry); the notification type `task_waiting_back` is gated by the existing "Due date reminders" switch.
6. **Reason and date are optional** on the API (agents may set Waiting without a date); the UI asks for both but lets
   the date be empty ("until I change it").
7. **`set_task_dependencies` / `list_ready_tasks` are personal-key MCP tools** (agents act with keys); the OAuth
   connection gets the read fields only.
8. **Links survive moves between projects, are dropped on moves to or from personal** (recorded in the activity).
9. **The picker searches the task's own workspace** (#276) through a small route under the task,
   `GET …/[taskRef]/dependencies/candidates?q=`, rather than a `workspace` parameter on `/api/tasks/list`: the route
   knows the task's workspace, the client does not (the task DTO carries no workspace), so a task of another workspace
   opened through a link finds its own workspace's tasks.
10. **`openableTaskProjectIds` lives in `server/utils/project-access.ts`** next to `resolveProjectRole`, the one place
    the "who can open a project" rule is written down (batch form, plus Tasks on).
11. **A move to or from personal tasks tells the dropped links' spaces to refresh**: `dropTaskDependencies` returns
    their spaces and the transfer publishes them after commit.
12. **Row and card meta lines wrap instead of clipping** (layout fixes after the combined screenshots): badges never
    shrink by default, so a Needs / Ready / Waiting chip inside a shrinking wrapper painted over priority and labels.
    The chips now shrink and truncate, and the row's meta line wraps to a second (or third) line on narrow widths; the
    project name moved after priority so it is the first to wrap. Rows are no longer always two lines.
13. **Priority Low / Medium / High draw three signal bars** (1, 2 or 3 filled, the rest faint) instead of Lucide's
    signal icons: `signal-low` alone is one short bar that read as a comma.
14. (Superseded by 18.) **Dependencies stack** unless the section is at least 36rem wide (container query): the docked pane, the sheet and
    phones show Needs first above Unlocks.
15. **The Tasks header wraps**: the title (with the project menu) keeps an 8rem basis; below that the toolbar moves
    under it and wraps among itself, so New task and search never leave the screen, whatever other stages add.
16. **The task sheet focuses itself on open**, not its first button (no focus ring drawn on the back button on every
    open); Tab still starts at the header buttons.
17. **Board columns are drawn again from the model after each drop.** A drop across columns could leave a copy of the
    card behind in the column it left (outside Vue's list); the next drag from that column then took the wrong card.
    This is what broke the "moves still pending" board e2e. The board's edges fade while more columns lie that way.
18. **The panel puts the description first and dependencies in the fields grid** (user feedback: the Dependencies
    block, with a bordered row per task and two dashed Add boxes, pushed the description below the fold). Order in the
    panel and the phone sheet: title, description (six lines, Show more), fields (with Needs / Unlocks rows), Waiting
    box, then the rest (comments; checklist and agent from 12B / 12C go after the fields when those merge). The
    Description heading shows only in Choose fields… The full page keeps its description under the title and moves
    Needs / Unlocks into the sidebar. A task without links costs one line ("Dependencies + Dependency"); the picker's
    side switch reaches the other side from any "+", so no empty row is needed for it.
19. **Struck through means done, nothing else.** A user photo showed a not-done linked task looking struck through;
    the rule (`line-through` only for `status === 'done'`) was right, and the line was the row's hover underline (the
    old rows underlined the title on hover, which on a zoomed-out tablet with a pointer resting on it reads as a
    strike). The chips have no hover underline (a muted background instead); the e2e checks that a not-done linked
    task has no line-through and a done one has.
