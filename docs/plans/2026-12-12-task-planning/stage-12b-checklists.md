# Stage 12B — Checklists Implementation Plan

**Goal:** A task can carry a checklist: short items with text and a done tick, in order. People add, tick, edit,
reorder and delete items in the task panel (above Description) and on the task page; list rows and board cards show
`n/m`. The API, OpenAPI and the MCP connection tools (`get_task`, `update_task`) carry it; changes are written to the
task's activity. Checklists stay in Veerify (never synced to GitHub).

**Issue:** #257. **Branch:** `agent/TASKS-12B-checklists` (cut from the Stage 12 plan commit, PR #265).
**Program:** `README.md` in this folder, outline 12B and user decision 5. **Spec:** the agreed mock ("Checklist" section
of the task sheet, the `n/m` chip in the row / card state chips).

**Tech stack:** as Stage 11 (Nuxt 3 / h3, Drizzle + Postgres 17, zod, vitest unit + `tests/integration`, Playwright on a
production build at 1280 px and 390 px, Options API, `components/ui` untouched, `vue-draggable-plus` for drag).

---

## Data model

New table `task_checklist_item` in `server/database/schema/tasks.ts` (one migration, `yarn db:generate`):

| Column               | Type                       | Notes                                                 |
| -------------------- | -------------------------- | ----------------------------------------------------- |
| `id`                 | text PK                    | UUID                                                  |
| `task_id`            | text → `task.id`, cascade  | Moves with the task (project ↔ personal keeps the id) |
| `position`           | double precision           | Fractional, like task positions (`positionBetween`)   |
| `text`               | text                       | 1–500 characters, trimmed, one line                   |
| `done`               | boolean, default false     |                                                       |
| `done_by_user_id`    | text → `user.id`, set null | Who ticked it (null while open)                       |
| `done_at`            | timestamp                  | When it was ticked (null while open)                  |
| `created_by_user_id` | text → `user.id`, set null |                                                       |
| `created_at`         | timestamp                  |                                                       |
| `updated_at`         | timestamp                  |                                                       |

Index `(task_id, position)`. At most **100 items per task** (`TASK_CHECKLIST_MAX` in `lib/task-checklist.ts`).

## Server

`server/services/tasks/checklist.ts`:

- `listChecklistItems(space, taskId)` — items of a live task, by position.
- `addChecklistItem`, `updateChecklistItem` (text and / or done), `moveChecklistItem` (`afterItemId`, null = first),
  `removeChecklistItem`: each in its own transaction, `lockLiveTask` first (the task's space lock, as links and
  comments), then `options.guard` (`TaskWriteChecks`, for the OAuth connection). 404 for an item of another task.
- `applyChecklistChanges(space, taskId, actor, { add, check, uncheck, remove }, options)` — several changes in one
  transaction, items named by id or by their exact text (case-insensitive); an unknown or ambiguous name fails the
  whole call with 400 and writes nothing. Used by MCP `update_task`.
- **For Stage 12F (task library):** `insertChecklistItems(tx, taskId, items: { text, done? }[], actorUserId, { activity })`
  appends items inside a transaction the caller already holds (it must hold the task's space lock, as task creation
  does), keeps the 100-item cap and records one activity entry unless `activity: false`.
- `copyChecklistForOccurrence(tx, fromTaskId, toTaskId)` — the next occurrence of a recurring task gets the same items,
  all open (`server/services/tasks/recurrence.ts`).
- `checklistSummaries(taskIds)` — one grouped count query for the task DTO.

Task DTO (`server/services/tasks/tasks.ts` `toDtos`): `checklist: { done: number; total: number }` on every task (list,
detail, across); `{ 0, 0 }` without items. Items are read from their own route, so list answers stay small.

Checklist writes do **not** move `task.updatedAt` (like links and comments): bulk Undo and the save queue compare it, and
ticking an item is not an edit of the task's fields. Realtime: routes call `publishTasksChanged(space)`.

Activity (`lib/task-activity.ts`): one new kind `checklist_changed` with `data: { added?, removed?, checked?, unchecked?,
renamed?: { from, to }[] }` (item texts). One entry per write; reordering records nothing. `describeTaskActivity` says
e.g. `added "Order parts" to the checklist`, `ticked "Order parts"`, `renamed a checklist item to "…"`.

Routes (under `server/api/tasks/projects/[projectId]/[taskRef]/checklist/`, access as links: any project member with
Tasks on, or the owner of a personal task; session or personal key), each with OpenAPI:

| Route                            | Purpose                                             |
| -------------------------------- | --------------------------------------------------- |
| `GET …/checklist`                | Items: id, text, done, position, doneBy, doneAt, …  |
| `POST …/checklist`               | Add `{ text, afterItemId? }` (end when absent), 201 |
| `PATCH …/checklist/[itemId]`     | `{ text?, done? }`                                  |
| `POST …/checklist/[itemId]/move` | `{ afterItemId: string \| null }` (null = first)    |
| `DELETE …/checklist/[itemId]`    | Remove                                              |

MCP (OAuth connection, `server/mcp/connection/tools.ts`): `get_task` returns `checklist: [{ id, text, done }]`;
`update_task` takes `checklist: { add?: string[], check?: string[], uncheck?: string[], remove?: string[] }`
(`tasks:write`, through `applyChecklistChanges` with the connection guard). Personal-key MCP reaches the routes through
`call_api` (OpenAPI). `docs/mcp.md` documents both.

GitHub: nothing changes. Checklist items never go to an issue and issue task lists never become items.

## UI

- `components/tasks/TaskChecklist.vue` (Options API): heading "Checklist" with `n/m` and a thin progress bar; items as
  checkbox + text; click the text to edit inline (Enter saves, Escape cancels, emptying the text keeps the old text:
  deleting is only the × button); × deletes; drag by the grip
  (`vue-draggable-plus`, handle only, works on touch) and Alt+↑ / Alt+↓ on a focused item to reorder; an "Add an item"
  field at the bottom (Enter adds and keeps focus; pasting several lines adds one item per line). Optimistic ticks with
  rollback and a toast on failure. Skeleton while loading, error with Retry. With a linked GitHub issue a muted line
  says "Only in Veerify: not synced to GitHub." Emits `changed({ done, total })`.
- `TaskDetailPanel.vue`: the section above Description; a new pane part `checklist` (`lib/task-pane.ts`) so Choose
  fields… can hide it. Not in the compact pane. On change the panel emits `changed` with the new summary, so the row
  updates at once.
- `TaskFullView.vue` (task page and full modal): the same component above Description; refreshes the activity.
- `components/tasks/TaskChecklistChip.vue`: `☑ n/m` (Lucide `list-checks`), green-ish when all done; on `TaskRow` meta
  line and `TaskCard` meta line, only when `total > 0`.

## Decisions made without the user

1. **`- [ ]` lines in descriptions are left alone.** No import into the checklist, no conversion, no rendering change.
   Descriptions are markdown that may also sync to a GitHub issue (where task lists mean something to GitHub); moving
   lines out would change the issue body. Someone who wants items can paste the lines into the Add field (one item
   per line).
2. **Not synced to GitHub**, in either direction (README 12B). The panel says so only when the task has an issue.
3. **One activity kind** (`checklist_changed`) with lists of what changed, rather than five kinds; reordering is not
   logged (noise).
4. **Checklist changes do not touch `task.updatedAt`**, as links and comments.
5. **Recurring tasks copy the checklist** to the next occurrence, every item open again (a repeating "release" task
   wants the same steps each time).
6. **Limits:** 100 items per task, 500 characters per item.
7. **`checklist` summary on every task DTO** (`{ done, total }`), items only from the checklist route and MCP `get_task`.
8. **MCP names items by id or exact text**, so an agent that read `get_task` can tick "Order parts" without ids.
9. **No new notifications** for checklist changes (followers are not notified of ticks).

## Tests

- Unit: `tests/task-checklist.test.ts` (input schema, `describeTaskActivity` for `checklist_changed`, name matching for
  MCP changes, chip text).
- Integration: `tests/integration/task-checklist.test.ts` (add / tick / rename / move / remove with activity; DTO
  summary in list and detail; cap of 100; item of another task 404; deleted task 404; personal task; `applyChecklistChanges`
  atomic failure; `insertChecklistItems` in a transaction; next occurrence copies items open).
- Playwright: `tests/e2e/tasks-checklist.spec.ts` at 1280 px (panel: add, tick, edit, reorder by keyboard, delete; row
  chip) and 390 px (sheet: add and tick; chip on the card / row).

## Gates

`corepack yarn harness:verify`, typecheck, lint, format:check, unit and integration tests, `openapi:check`,
`db:check-migrations`, the Playwright specs above plus the tasks specs that touch the panel. Review with `sol-loop` (or
`code-review` high), then ready (not merged).

## Review (built)

No Sol reviewer was available here (Codex CLI not installed), so the branch was reviewed with `code-review` at high
effort. Fixed from it:

- MCP `update_task` ran the checklist and the field changes in two transactions; now one (`updateTask`'s
  `alsoInTransaction` runs `applyChecklistChangesInTx` under the same lock), so a refused call changes nothing.
  `update_task` is now marked not idempotent and destructive (it can add and remove items).
- The panel's write queue had no time limit: each write now runs under `withSaveDeadline`. After a failed write the
  checklist is read again only once the queue is empty, so later queued changes keep their optimistic state.
- A pasted list is one `POST …/checklist` with `items` (one activity entry, one realtime publish) instead of one request
  per line.
- `checklist_changed` is described in the MCP `task_changes` feed (only the task's own item texts).
- `get_task` reads comments, checklist and reminders together.

Left as follow-ups (narrow): rebalancing updates items one by one (only when 100 inserts land in the same gap); the
write queue is shared when the panel switches tasks while writes are still running (later writes wait, nothing is
lost or misdirected).
