# Stage 01A — Core data and API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the server half of Tasks: the `tasksEnabled` tool, the task tables, per-project keys (`VEER-31`), and an authorized CRUD + move + settings API that Stage 01B's UI consumes.

**Architecture:** A new `server/database/schema/tasks.ts`, pure helpers in `lib/tasks.ts` (shared with the UI), database logic in `server/services/tasks/*` (tested against real Postgres), and thin routes under `server/api/tasks/projects/[projectId]/` guarded by `requireTasksAccess`, mirroring the Status tool (`server/utils/status-access.ts`, `server/api/status/projects/[projectId]/monitors/*`).

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, vitest (unit + `tests/integration`).

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (sections Goals, Data model, Statuses, Notifications).

## Global Constraints

- `createError()` for every server error, with `data: createErrorResponse(ErrorCode.X, msg)`; success bodies via `createSuccessResponse(data)`; POST that creates returns 201.
- Every route file starts with an `@openapi` YAML block (`yarn openapi:check`), then `yarn openapi:generate` and commit `server/generated/openapi-routes.ts`.
- Schema changes only via `yarn db:generate` (next migration is `0081`). Never hand-edit SQL.
- Ids are `text` filled with `crypto.randomUUID()`; enums are `text` + `check()`; timestamps `timestamp(...).$defaultFn(() => new Date()).notNull()`.
- Statuses fixed: `backlog`, `todo`, `in_progress`, `review`, `done`. Types: `bug`, `story`, `task`. Priorities: `none`, `low`, `medium`, `high`, `urgent` (default `none`).
- `doneRetentionDays` default **14**. Task key format `^[A-Z][A-Z0-9]{1,9}$`, unique per organization.
- Not in this stage: epics, comments, personal tasks (`projectId` stays NOT NULL), dates, GitHub, UI.
- Gates: `yarn harness:verify` (typecheck, test, lint, format, Playwright-if-available, integration-if-available). Conventional Commits.

## Review Focus

1. Two people creating tasks in the same project at the same moment must get distinct, gap-free numbers → concurrency integration test in Task 3.
2. A user without access to the project (or with the tool off) must not learn a task exists, including through the key resolver → 404/403 tests in Task 5 and Task 7.
3. Assigning someone who cannot open the project must be rejected (400), not silently stored → test in Task 4.
4. Moving cards repeatedly between the same two neighbours must not collapse positions into duplicates → rebalance test in Task 2 and Task 4.
5. Two projects in one organization must not end up with the same key, including the auto-derived default (`Veerify` and `Veery` both deriving `VEER`) → test in Task 3.

---

### Task 1: `tasksEnabled` tool and shared constants

**Files:**

- Modify: `lib/modules.ts` (union + `MODULES` entry), `tests/modules.test.ts`, `server/api/projects/[slug].put.ts` (OpenAPI text/enum listing module keys)
- Create: `lib/tasks.ts`
- Test: `tests/tasks-lib.test.ts`

**Interfaces:**

- Produces (in `lib/tasks.ts`):
  - `TASK_STATUSES = ['backlog','todo','in_progress','review','done'] as const`, `type TaskStatus`
  - `TASK_TYPES = ['bug','story','task'] as const`, `type TaskType`
  - `TASK_PRIORITIES = ['none','low','medium','high','urgent'] as const`, `type TaskPriority`
  - `TASK_STATUS_LABELS: Record<TaskStatus,string>` = Backlog, Todo, In progress, Review, Done (same for types: Bug, Story, Task; priorities: No priority, Low, Medium, High, Urgent)
  - `TASK_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/`
  - `formatTaskKey(key: string, number: number): string` → `"VEER-31"`
  - `parseTaskRef(ref: string): { key: string; number: number } | null` — case-insensitive input, returns uppercased key; `null` for anything not `KEY-<positive int>`
  - `deriveTaskKey(projectName: string): string` — uppercase ASCII letters/digits of the name, first 4, must start with a letter (prefix `T` if it doesn't), pad to at least 2 with `X`; `"Veerify"`→`"VEER"`, `"my app"`→`"MYAP"`, `"3d"`→`"T3D"`, `"Ø"`→`"TX"`
  - `positionBetween(before: number | null, after: number | null): number` — both null → `1024`; only `before` → `before + 1024`; only `after` → `after - 1024`; both → midpoint
  - `needsRebalance(before: number | null, after: number | null): boolean` — true when both set and `after - before < 1e-6`

- [ ] **Step 1: Write failing tests** in `tests/tasks-lib.test.ts`: `formatTaskKey('VEER',31)==='VEER-31'`; `parseTaskRef('veer-31')` → `{key:'VEER',number:31}`; `parseTaskRef('VEER-0')`, `'VEER'`, `'1-2'`, `'VEER-1x'` → `null`; the four `deriveTaskKey` examples above; every derived key matches `TASK_KEY_PATTERN`; `positionBetween` cases above; `needsRebalance(1, 1+1e-7)===true`, `needsRebalance(1,2)===false`. In `tests/modules.test.ts` extend the expected keys with `tasksEnabled` (default `false`).
- [ ] **Step 2: Run** `yarn vitest run tests/tasks-lib.test.ts tests/modules.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** `lib/tasks.ts`; add to `lib/modules.ts`: `{ key: 'tasksEnabled', label: 'Tasks', icon: 'lucide:square-check-big', description: "Plan and track your team's work on a board", dataLabel: 'tasks', default: false }`; add `tasksEnabled` wherever `[slug].put.ts` documents module keys.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(tasks): add Tasks tool switch and shared task constants`

### Task 2: Schema and migration

**Files:**

- Create: `server/database/schema/tasks.ts`
- Modify: `server/database/schema/index.ts` (`export * from './tasks'`)
- Generated: `server/database/migrations/0078_*.sql` + snapshot/journal

**Interfaces:**

- Produces tables (Drizzle names → SQL names):
  - `taskProjectSettings` (`task_project_settings`): `projectId` PK FK→project cascade; `organizationId` FK→organization cascade, not null; `key` text not null; `doneRetentionDays` integer not null default 14; `createdAt`, `updatedAt`. `uniqueIndex('task_project_settings_org_key_idx').on(organizationId, key)`; check key matches `^[A-Z][A-Z0-9]{1,9}$`; check `done_retention_days between 1 and 365`.
  - `taskCounter` (`task_counter`): `projectId` PK FK cascade; `nextNumber` integer not null default 1.
  - `task` (`task`): `id` text PK; `projectId` not null FK cascade; `number` integer not null; `type` text not null default `'task'`; `status` text not null default `'backlog'`; `priority` text not null default `'none'`; `title` text not null; `description` text not null default `''`; `position` doublePrecision not null; `createdByUserId` FK→user set null; `createdAt`; `updatedAt`; `completedAt` timestamp null; `deletedAt` timestamp null. Indexes: `uniqueIndex('task_project_number_idx').on(projectId, number)`, `index('task_project_status_position_idx').on(projectId, status, position)`. Checks for type/status/priority value lists (from Global Constraints).
  - `taskAssignee` (`task_assignee`): `taskId` FK→task cascade; `userId` FK→user cascade; `createdAt`. `primaryKey({ columns: [taskId, userId] })`, `index('task_assignee_user_idx').on(userId)`.
  - Export row types: `TaskRow = typeof task.$inferSelect`, `TaskProjectSettingsRow`.

- [ ] **Step 1: Write the schema** following `server/database/schema/status.ts` style (object-form table callback, `check()` with `sql`).
- [ ] **Step 2: Run** `yarn db:generate` → one new `0078_*.sql` creating exactly these four tables. Read the SQL; it must contain the checks and indexes above and no changes to other tables.
- [ ] **Step 3: Run** `yarn db:migrate` against the local DB → exits 0.
- [ ] **Step 4: Run** `yarn typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(tasks): add task tables`

### Task 3: Key settings and number allocation (services)

**Files:**

- Create: `server/services/tasks/settings.ts`, `server/services/tasks/counter.ts`
- Test: `tests/integration/task-counter.test.ts`, `tests/integration/task-settings.test.ts`

**Interfaces:**

- Consumes: Task 1 `deriveTaskKey`, `TASK_KEY_PATTERN`; Task 2 tables.
- Produces:
  - `type Tx` = same definition as `server/utils/support-counter.ts`.
  - `allocateTaskNumber(tx: Tx, projectId: string): Promise<number>` — copy of `allocateConversationDisplayId`'s algorithm on `taskCounter.nextNumber`.
  - `ensureTaskSettings(project: { id: string; organizationId: string; name: string }): Promise<TaskProjectSettingsRow>` — returns the row, creating it on first use with `deriveTaskKey(name)`; on a key collision in the organization tries `KEY2`, `KEY3`, … (trimmed so the whole key stays ≤ 10 chars); safe under two concurrent first calls and under two projects racing for the same key (insert `onConflictDoNothing` with no conflict target, so it covers both the PK and the org-key index; then re-select this project's row and, if none, try the next suffix).
  - `updateTaskSettings(projectId: string, organizationId: string, patch: { key?: string; doneRetentionDays?: number }): Promise<TaskProjectSettingsRow>` — throws `createError` 409 `CONFLICT` "Key already used by another project" when the key exists in the org; 400 when it fails `TASK_KEY_PATTERN`. A rename changes every task's key at once: old keys stop resolving to the original task, and the freed key can be claimed by another project in the org, after which an old key (e.g. in a notification link) can resolve to that project's task with the same number (no alias or reservation in 01A; redirects are a follow-up).

- [ ] **Step 1: Write failing integration tests** (pattern: `tests/integration/support-counter.test.ts` — random org/project ids, cleanup by org cascade):
  - `allocates 1..100 with no duplicates under 100 concurrent transactions`
  - `numbers are per project` (two projects both start at 1)
  - `ensureTaskSettings derives VEER for "Veerify" and VEER2 for "Veery" in the same org`
  - `ensureTaskSettings returns the same row when called twice concurrently`
  - `updateTaskSettings rejects a key used by another project in the org with 409`, `rejects "veer-1" with 400`, `allows the same key in a different org`
- [ ] **Step 2: Run** `yarn test:integration:postgres:if-available` → the new tests FAIL (not skip; if it skips, start Postgres per AGENTS.md first).
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(tasks): allocate task numbers and project keys`

### Task 4: Task service (create, list, get, update, move, delete)

**Files:**

- Create: `server/services/tasks/tasks.ts`, `server/utils/task-input.ts`
- Test: `tests/integration/task-service.test.ts`, `tests/task-input.test.ts`

**Interfaces:**

- Consumes: Task 1 constants and `positionBetween`/`needsRebalance`; Task 3 `allocateTaskNumber`, `ensureTaskSettings`; `hasProjectAccess(projectId, userId)` from `server/utils/project-access.ts`.
- Produces:
  - `type TaskDto = { id; projectId; number; key: string /* "VEER-31" */; type; status; priority; title; description; position; assignees: { id: string; name: string; image: string | null }[]; createdByUserId: string | null; createdAt: string; updatedAt: string; completedAt: string | null }`
  - zod in `task-input.ts`: `createTaskSchema` `{ title: string 1..300 trimmed; description?: string ≤ 50000; type?: TaskType; status?: TaskStatus; priority?: TaskPriority; assigneeIds?: string[] ≤ 20 unique }`; `updateTaskSchema` = all optional, at least one key; `moveTaskSchema` `{ status: TaskStatus; beforeId?: string | null; afterId?: string | null }`; `listTasksQuerySchema` `{ status?: TaskStatus (comma list allowed); assignee?: string /* userId | 'me' | 'none' */; type?; priority?; board?: '1' }`; `updateTaskSettingsSchema` `{ key?: string; doneRetentionDays?: int 1..365 }`.
  - `createTask(project, actorUserId, input): Promise<TaskDto>` — one transaction: `allocateTaskNumber`, position = `positionBetween(max position in that status, null)`, insert task + assignees. `status: 'done'` on create sets `completedAt`.
  - `listTasks(projectId, actorUserId, query): Promise<TaskDto[]>` — excludes `deletedAt`; ordered by status order then `position`; `board=1` also excludes `done` tasks with `completedAt` older than `doneRetentionDays`.
  - `getTask(projectId, ref: string): Promise<TaskDto | null>` — `ref` is a task id or `KEY-N` (resolved through the project's settings key); never returns deleted tasks.
  - `updateTask(projectId, taskId, actorUserId, patch): Promise<{ task: TaskDto; addedAssigneeIds: string[] }>` — entering `done` sets `completedAt = now`, leaving clears it; `assigneeIds` replaces the set.
  - `moveTask(projectId, taskId, input): Promise<TaskDto>` — sets status and places the card against the live column: right below `beforeId` (between it and its current successor) when given, else right above `afterId`, else at the end; `beforeId` wins when both are given and no longer adjacent. `beforeId`/`afterId` must be tasks in the same project and target status (else 400); when `needsRebalance`, renumbers that status column in steps of 1024 in the same transaction first. Create, update, move and delete take a per-project `pg_advisory_xact_lock` before reading neighbours, so concurrent moves and rebalances never interleave. Done/completedAt rule as in update.
  - `softDeleteTask(projectId, taskId): Promise<void>`.
  - Every assignee id must pass `hasProjectAccess(projectId, id)`, else `createError` 400 `VALIDATION_ERROR` "Assignee cannot open this project".

- [ ] **Step 1: Write failing tests.** Unit (`tests/task-input.test.ts`): empty title rejected, 301-char title rejected, unknown status rejected, duplicate assignee ids rejected, empty update object rejected. Integration (`tests/integration/task-service.test.ts`, seeded org + owner + member + outsider + project with tasks on):
  - `createTask returns key VEER-1 then VEER-2`
  - `create with status done sets completedAt`
  - `listTasks board=1 hides done tasks completed 15 days ago but shows ones completed 13 days ago` (set `completedAt` directly)
  - `getTask resolves "veer-2" and the id, and returns null for a deleted task`
  - `updateTask to done sets completedAt and back to todo clears it`
  - `updateTask rejects an outsider as assignee with 400`
  - `moveTask between two cards lands strictly between them`
  - `moving 60 times into the same gap keeps all positions in the column distinct` (rebalance)
  - `moveTask rejects a beforeId from another status with 400`
- [ ] **Step 2: Run** `yarn vitest run tests/task-input.test.ts` and `yarn test:integration:postgres:if-available` → FAIL.
- [ ] **Step 3: Implement** `task-input.ts` and `tasks.ts`.
- [ ] **Step 4: Run** both → PASS.
- [ ] **Step 5: Commit** `feat(tasks): task service with keys, positions and assignees`

### Task 5: Access guard

**Files:**

- Create: `server/utils/task-access.ts`
- Test: `tests/task-access.test.ts` (pattern: `tests/support-access.test.ts` / `tests/marketing-access.test.ts`, mocking `requireAuth` and `requireProjectRole`)

**Interfaces:**

- Produces: `requireTasksAccess(event: H3Event, options?: { admin?: boolean }): Promise<{ session; project: ProjectRow; role: ProjectRole; canManage: boolean }>` — same shape and order as `requireStatusAccess`; tool-off message "Tasks is not enabled for this project"; admin-only message "Only project admins can change task settings". Imports h3 explicitly.

- [ ] **Step 1: Write failing tests:** tool off → 403 with that message; non-admin with `admin: true` → 403; member with tool on → returns `canManage: false`; unknown project propagates 404.
- [ ] **Step 2: Run** `yarn vitest run tests/task-access.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): authorize task routes`

### Task 6: Assignment notifications and realtime

**Files:**

- Modify: `server/utils/notifications.ts` (`NotificationType` + `PREFERENCE_KEY_BY_TYPE`), `server/api/notifications/preferences.get.ts` (`DEFAULT_PREFERENCES`), `server/api/notifications/preferences.put.ts` (zod whitelist)
- Create: `server/utils/task-realtime.ts`
- Test: `tests/task-notifications.test.ts`

**Interfaces:**

- Produces:
  - Notification type `'task_assigned'`, gated by preference key `taskAssigned` (default `true`).
  - `notifyTaskAssigned(params: { task: TaskDto; projectId: string; assigneeIds: string[]; actor: { id: string; name: string } }): Promise<void>` in `task-realtime.ts` — calls `notifyUser` for each id except the actor; title `"<actor> assigned you <KEY-N>"`, body = task title, link `/tasks/<KEY-N>`. Never throws (log and continue).
  - `publishTasksChanged(projectId: string): Promise<void>` — `publishRealtime(projectChannel(projectId), { type: 'tasks.changed', projectId })`, no new envelope fields.

- [ ] **Step 1: Write failing tests** (mock `notifyUser` and `publishRealtime`): self-assignment sends nothing; two assignees → two calls with the link `/tasks/VEER-3`; a throwing `notifyUser` does not reject; `publishTasksChanged` publishes on `project:<id>` with type `tasks.changed`.
- [ ] **Step 2: Run** `yarn vitest run tests/task-notifications.test.ts` → FAIL.
- [ ] **Step 3: Implement**, and add `taskAssigned: true` to defaults and the put whitelist.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): notify assignees and publish task changes`

### Task 7: Routes

**Files (all under `server/api/tasks/`):**

- `projects/[projectId]/index.get.ts` — list (`listTasksQuerySchema`), member
- `projects/[projectId]/index.post.ts` — create, member, 201
- `projects/[projectId]/settings.get.ts` — `ensureTaskSettings`, member
- `projects/[projectId]/settings.put.ts` — `updateTaskSettings`, admin
- `projects/[projectId]/[taskRef]/index.get.ts` — `getTask`, 404 "Task not found"
- `projects/[projectId]/[taskRef]/index.patch.ts` — `updateTask` then `notifyTaskAssigned(addedAssigneeIds)`
- `projects/[projectId]/[taskRef]/index.delete.ts` — soft delete, member
- `projects/[projectId]/[taskRef]/move.post.ts` — `moveTask`
- `resolve/[ref].get.ts` — `KEY-N` → `{ projectId, taskId, key }` within the session's active organization (`session.activeOrganizationId` from `requireAuth`); 404 "Task not found" for unknown key, no active workspace, no access, tool off or deleted (same status and message for all of them; response timing is not made constant)
- Test: `tests/tasks-routes.test.ts`; regenerate `server/generated/openapi-routes.ts`

**Interfaces:**

- Consumes: Tasks 3–6.
- Produces: JSON `{ success: true, data }` with `data: TaskDto | TaskDto[] | TaskProjectSettingsRow | { projectId, taskId, key }`. Every mutating route calls `publishTasksChanged(projectId)` after commit.

- [ ] **Step 1: Write failing route tests** (pattern: `tests/csat-summary-route.test.ts` — stub h3 globals, mock `task-access`, services and realtime): create returns 201 and publishes; patch with new assignees calls `notifyTaskAssigned` with only the added ids; get of a missing ref → 404; settings.put calls `requireTasksAccess` with `{ admin: true }`; resolve returns 404 when the user has no access to the project that owns the key.
- [ ] **Step 2: Run** `yarn vitest run tests/tasks-routes.test.ts` → FAIL.
- [ ] **Step 3: Implement** the routes, each with an `@openapi` block (tags `[Tasks]`, auth line as in `monitors/index.post.ts`).
- [ ] **Step 4: Run** `yarn openapi:generate && yarn openapi:check && yarn vitest run tests/tasks-routes.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(tasks): task API routes`

### Task 8: Verify the stage

- [ ] **Step 1: Run** `yarn harness:verify` → all gates pass; note any guarded suite that skipped and why.
- [ ] **Step 2: Run** `yarn format:check` → PASS (`yarn format` if not).
- [ ] **Step 3: Commit** any formatting fixes: `chore(tasks): format`
