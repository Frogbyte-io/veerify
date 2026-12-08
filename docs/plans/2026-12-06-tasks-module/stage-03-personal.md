# Stage 03 — Personal and cross-project Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Personal tasks in a built-in personal space (private to their owner, numbered `ME-n`), My tasks across every
workspace, All projects grouped by project, and moving tasks between personal and projects with key redirects.

**Architecture:** Stage 03 is over the ~3000-line budget for one PR (schema, a space abstraction through the task
services, transfers, two cross-project queries, ~15 route edits, three pages, the task page and Playwright), so it
ships as two stacked PRs:

- **03A — server** (`agent/TASKS-03-personal`, this PR): schema, the `TaskSpace` abstraction, personal CRUD,
  transfers and redirects, key resolution, My tasks and All projects queries, routes and OpenAPI.
- **03B — UI** (`agent/TASKS-03B-personal-ui`, stacked on 03A): sidebar items under _You_, Personal page, My tasks
  page, All projects on `/tasks`, the task page in the personal space, the move dialogs, quick-create "Personal",
  Playwright.

A task lives in a **space**: a project (`task.projectId`) or a person's personal space (`task.ownerUserId`). Services
take a `SpaceRef` (a project id string, as today, or a `TaskSpace`), so existing callers and tests keep working.
Routes reuse the existing tree: the path segment `personal` in place of a project id (`/api/tasks/projects/personal/…`)
always means the caller's own personal space, so nobody can name another person's space in a URL.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, vitest (unit + `tests/integration`), Playwright
and Options API pages (03B).

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Personal tasks; Views → My tasks, All projects, Quick-create;
Mentions; Decisions). Base: `stage-01a-core-api.md`, `stage-01b-core-ui.md`, `stage-02-collab.md`.

## Decisions (builder's call, recorded here)

- **Personal keys are `ME-<n>`**, numbered per user from a new `task_personal_counter`. `ME` is reserved: the
  `task_project_settings` key check refuses it, `updateTaskSettings` answers 400 "ME is reserved for personal tasks",
  and `deriveTaskKey` turns `ME` into `MEX`. So `ME-12` in a URL or in `/api/tasks/resolve` always means the caller's
  own personal task, and never a project's. (The module is not on `main` yet, so no stored key is `ME`.)
- **Access:** personal tasks are reached only through the `personal` space segment (the caller's own) and My tasks
  (`ownerUserId = caller`). Every project-space query filters `task.projectId = <id>`, which never matches a personal
  task, so a project route given a personal task id is 404. Workspace owners and admins get no branch.
- **Personal fields:** status, priority, type (kept, default `task`; the UI may hide it), title, description,
  comments, links, activity. Create/patch with non-empty `assigneeIds`, a non-null `epicId` or a `feedbackId` is 400
  "Personal tasks have no assignees, epics or feedback links". Personal texts store no mention rows and notify nobody;
  a mention that is new to the text is 400 "Personal tasks cannot mention people" (unchanged old mentions pass, so a
  comment written in a project stays editable).
- **Moves** (`transfer`): one route, `POST …/{taskRef}/transfer { to: 'personal' | <projectId> }`.
  - Personal → project: owner only; the target needs project access and Tasks on. New number from the project counter,
    end of its status column; comments, links, activity, priority, status, type, description kept. Mentions still
    in its texts (from an earlier project) get their rows back without an access check or notification, so later
    edits neither re-notify those people nor fail on them.
  - Project → personal: the task's creator or a project admin; it lands in **the mover's** personal space. Refused
    (409 "Unlink the GitHub issue first") when `taskHasGithubLink` (a hook that returns false until Stage 07).
    Clears assignees, epic, feedback links and mention rows; comments by others are kept (03B marks a comment whose
    author is not the owner as "from <name>"; the data is the author id already on the comment).
  - Project → another project: 400 "Moving between projects is not supported".
  - Both write activity `moved_to_project { from, to, projectId }` / `moved_to_personal { from, to }` (keys).
  - Both spaces are locked with the advisory lock in a sorted order, so opposite moves cannot deadlock.
- **Redirects:** a `task_key_redirect` row per old key (`projectId`+`number` or `ownerUserId`+`number` → `taskId`).
  Numbers are never reused, so a live key and a redirect never collide. `resolveTaskKey` follows a redirect only to a
  live task the caller can open now (same checks as a direct hit), so an old project key of a task that went
  personal is 404 for everyone but its new owner.
- **My tasks** (`GET /api/tasks/mine`): one task query over every project the caller can open in all their
  workspaces with Tasks on (restricted ones only with access), plus their personal tasks. `assignee`: `me` (default;
  personal tasks count as mine), `anyone`, `none` (personal tasks excluded). Filters `project` (id or `personal`),
  `status`, `type`; `limit` 1..500 (default 200), `offset`; response `{ tasks, projects, hasMore }`, newest update first.
- **All projects** (`GET /api/tasks/all`): the scope's projects (`requireScopedProjects(event, { module: 'tasksEnabled' })`,
  so a single-project scope returns that project), the board filters of the project list, the same paging and
  response shape. Personal tasks never appear. `board=1` applies each project's own Done retention in SQL.
- **Realtime:** personal changes publish `{ type: 'tasks.changed', userId }` on `user:<id>`; a transfer publishes on
  both spaces.

## Global Constraints

- `createError()` for every server error, with `data: createErrorResponse(ErrorCode.X, msg)`; success bodies via
  `createSuccessResponse(data)`; POST that creates returns 201.
- Every route file has an `@openapi` block (tags `[Tasks]`, the cookie/API-key auth sentence and `security` list of
  `index.post.ts`); then `yarn openapi:generate`; `yarn openapi:check` passes.
- Schema changes only via `yarn db:generate` (next migration `0083`), then `yarn db:migrate`. Never hand-edit SQL.
- Personal key prefix `ME`; space segment `personal`; activity kinds `moved_to_project`, `moved_to_personal`.
- Out of scope: saved views, timeline, dates/due grouping, reminders, following, Inbox → task, GitHub, command palette.
- 03B: Options API only, `<Skeleton>` while loading, `components/ui` untouched, every UI workflow in Playwright.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A workspace owner/admin naming another member's personal task — its id on a project route, `ME-n` on resolve,
   My tasks, All projects — must get 404 or nothing → integration tests in Tasks 2 and 4, route test in Task 5.
2. An old key must not reveal where its task went: `VEER-40` after a move to personal is 404 for other members; `ME-5`
   resolves only for its owner → integration tests in Task 3.
3. Concurrent personal creates and transfers must get unique numbers, and two opposite moves must not deadlock →
   `Promise.all` integration tests in Tasks 2 and 3.
4. Moving into a project the caller cannot open, in another workspace they are not in, or with Tasks off must be
   refused and leave the task unchanged → route tests in Task 5, service test in Task 3.
5. My tasks must follow access exactly: a restricted project shows only to its members, a project with Tasks off and
   another workspace's project the caller left are absent → integration tests in Task 4.

---

# Part 03A — server (this PR)

### Task 1: Schema, migration and pure helpers

**Files:**

- Modify: `server/database/schema/tasks.ts`, `lib/tasks.ts`, `lib/task-activity.ts`, `server/services/tasks/settings.ts`
- Generated: `server/database/migrations/0080_*.sql` + snapshot/journal
- Test: `tests/tasks-lib.test.ts`, `tests/task-activity.test.ts`

**Interfaces:**

- `task.projectId` nullable; `task.ownerUserId` text FK→user cascade; `check('task_space_check', (project_id is null) <> (owner_user_id is null))`;
  `uniqueIndex('task_owner_number_idx').on(ownerUserId, number)`.
- `taskPersonalCounter` (`task_personal_counter`): `userId` PK FK→user cascade, `nextNumber` int not null default 1.
- `taskKeyRedirect` (`task_key_redirect`): `id`; `taskId` FK cascade not null; `projectId` FK→project cascade null;
  `ownerUserId` FK→user cascade null; `number` int not null; `createdAt`. Check exactly one of project/owner;
  `uniqueIndex('task_key_redirect_project_idx').on(projectId, number)`, `uniqueIndex('task_key_redirect_owner_idx').on(ownerUserId, number)`.
- `task_project_settings_key_check` gains `and key <> 'ME'`.
- `lib/tasks.ts`: `PERSONAL_SPACE = 'personal'`, `PERSONAL_TASK_KEY = 'ME'`, `isReservedTaskKey(key): boolean`;
  `deriveTaskKey` never returns `ME`.
- `lib/task-activity.ts`: kinds `moved_to_project`, `moved_to_personal`; `describeTaskActivity` → `moved it to VEER-40`
  and `moved it to personal tasks as ME-3`.

- [ ] **Step 1: Write failing tests:** `deriveTaskKey('Me') === 'MEX'`, `deriveTaskKey('Meet') === 'MEET'`;
      `isReservedTaskKey('ME')` true, `'MEX'` false; `parseTaskRef('me-12')` → `{ key: 'ME', number: 12 }`;
      `describeTaskActivity({ kind: 'moved_to_project', data: { from: 'ME-1', to: 'VEER-40' } })` →
      `'moved it to VEER-40'`; `moved_to_personal` with `to: 'ME-3'` → `'moved it to personal tasks as ME-3'`.
- [ ] **Step 2: Run** `yarn vitest run tests/tasks-lib.test.ts tests/task-activity.test.ts` → FAIL.
- [ ] **Step 3: Implement** the helpers and schema; `updateTaskSettings` refuses a reserved key with 400.
- [ ] **Step 4: Run** `yarn db:generate` → one `0080_*.sql` with exactly these changes; `yarn db:migrate` → exit 0;
      the tests → PASS.
- [ ] **Step 5: Commit** `feat(tasks): personal task columns, counter and key redirects`

### Task 2: Task spaces and personal CRUD

**Files:**

- Create: `server/services/tasks/space.ts`
- Modify: `server/services/tasks/counter.ts`, `server/services/tasks/tasks.ts`, `server/services/tasks/comments.ts`,
  `server/services/tasks/mentions.ts`, `server/services/tasks/epics.ts` (nullable `projectId` only)
- Test: `tests/integration/task-personal.test.ts`

**Interfaces:**

- `space.ts`: `type TaskSpace = { kind: 'project'; projectId: string } | { kind: 'personal'; userId: string }`;
  `type SpaceRef = string | TaskSpace` (a string is a project id); `toSpace(ref: SpaceRef): TaskSpace`;
  `personalSpace(userId)`, `projectSpace(projectId)`; `spaceWhere(space): SQL` (personal: `project_id is null and owner_user_id = userId`);
  `spaceLockKey(space): string` (`tasks:<projectId>` as today, `tasks:user:<userId>`); `lockTaskSpaces(tx, spaces: TaskSpace[])` (sorted keys).
- `counter.ts`: `allocatePersonalTaskNumber(tx, userId): Promise<number>` (same algorithm on `task_personal_counter`).
- `tasks.ts`: `TaskDto.projectId: string | null`, `TaskDto.ownerUserId: string | null`;
  `createPersonalTask(userId: string, input: CreateTaskInput): Promise<TaskDto>`; `listTasks`, `getTask`,
  `updateTask`, `moveTask`, `softDeleteTask` take `SpaceRef` as their first argument; the personal space uses key `ME`
  and a 14-day Done retention. Internal `toDtos(rows, keyOf: (row) => string)`.
- `mentions.ts`: `assertNoNewMentions(previous: string, next: string): void` (400 "Personal tasks cannot mention people").
- `comments.ts`: `createTaskComment` / `updateTaskComment` take `SpaceRef`; personal → `assertNoNewMentions`, no rows,
  `mentionedUserIds: []`.

- [ ] **Step 1: Write failing integration tests** (`taskFixture`):
  - `personal tasks are numbered per user: owner ME-1, ME-2; member ME-1`
  - `concurrent personal creates get distinct numbers` (5 in `Promise.all` → 1..5)
  - `getTask(personalSpace(owner), 'ME-1') finds it; personalSpace(member) and projectSpace(proj) by its id are null`
  - `listTasks(personalSpace) returns only the owner's tasks; listTasks(proj) never returns personal tasks`
  - `create with assigneeIds, epicId or feedbackId is 400; update with assigneeIds [u] is 400`
  - `a description or comment that adds a mention is 400; editing a comment keeping an old mention passes`
  - `updateTask, moveTask and softDeleteTask of the owner's task through personalSpace(member) are 404`
  - `a task row with both projectId and ownerUserId is refused by the check constraint`
- [ ] **Step 2: Run** `npx vitest run -c vitest.integration.config.ts tests/integration/task-personal.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it and the existing `task-*.test.ts` integration files → PASS.
- [ ] **Step 5: Commit** `feat(tasks): personal space for tasks`

### Task 3: Transfers, redirects and key resolution

**Files:**

- Create: `server/services/tasks/transfer.ts`, `server/services/tasks/resolve.ts`
- Test: `tests/integration/task-transfer.test.ts`

**Interfaces:**

- `transfer.ts`:
  - `transferToProject(ownerUserId: string, taskId: string, target: { id: string; organizationId: string; name: string }): Promise<TaskDto>` —
    404 unless the task is the owner's live personal task. Caller (route) has checked target access and Tasks on.
  - `transferToPersonal(projectId: string, taskId: string, actor: { id: string; canManage: boolean }): Promise<TaskDto>` —
    403 "Only the task's creator or a project admin can move it to personal tasks"; 409 when `taskHasGithubLink`.
  - `taskHasGithubLink(tx, taskId): Promise<boolean>` — returns false (Stage 07 hook).
- `resolve.ts`: `resolveTaskKey(userId: string, organizationId: string | null, ref: string): Promise<{ projectId: string; taskId: string; key: string } | null>` —
  `projectId` is `'personal'` for personal tasks; `ME-n` looks in the caller's space then their redirects; `KEY-n` in
  the active organization then its redirects; the result must be a live task the caller can open (project role and
  Tasks on, or owner). `key` is the current key.

- [ ] **Step 1: Write failing integration tests:**
  - `personal → project: new key from the project counter, comments/links/activity kept, moved_to_project recorded, ME-1 resolves to VEER-n for the owner`
  - `ME-1 of the owner never resolves for the member (their own ME-1 or nothing)`
  - `project → personal by the creator: assignees, epic, feedback links and mention rows cleared, other people's comments kept, key ME-n of the mover`
  - `project → personal by a member who did not create it is 403 and changes nothing; by a project admin lands in the admin's space`
  - `after project → personal, VEER-n is 404 for the member and redirects for the new owner`
  - `a moved-back task (personal → project → personal) resolves both old keys for its owner`
  - `two opposite transfers by one user in Promise.all both finish with unique numbers`
  - `transferToProject of another user's personal task is 404`
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** (both spaces locked via `lockTaskSpaces`; redirect row inserted with the old key).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): move tasks between personal and projects with key redirects`

### Task 4: My tasks and All projects queries

**Files:**

- Modify: `server/utils/project-access.ts`, `server/services/tasks/tasks.ts`, `server/utils/task-input.ts`
- Test: `tests/integration/task-across.test.ts`, `tests/task-input.test.ts`

**Interfaces:**

- `project-access.ts`: `listAccessibleProjectsForUser(userId: string): Promise<Array<ProjectRow & { role: ProjectRole; organizationName: string }>>` —
  three queries (memberships, projects of those organizations, explicit project memberships), same rules as
  `listAccessibleProjects`.
- `tasks.ts`: `type TaskProjectRef = { id; name; key: string | null; organizationId; organizationName }`;
  `listTasksAcross(params: { projectIds: string[]; personalOwnerId: string | null; actorUserId: string; filters: AcrossFilters; limit: number; offset: number }): Promise<{ tasks: TaskDto[]; hasMore: boolean }>` —
  one task query (left join `task_project_settings` for key and retention), plus one assignee and one epic query.
  `AcrossFilters = { status?: TaskStatus[]; type?: TaskType; priority?: TaskPriority; assignee?: string /* me | anyone | none | user id */; board?: boolean }`.
- `task-input.ts`: `myTasksQuerySchema { assignee: 'me'|'anyone'|'none' default 'me'; project?: string; status?; type?; limit 1..500 default 200; offset ≥ 0 default 0 }`;
  `allTasksQuerySchema` = list query without `epic`/`feedback` plus `limit`, `offset`.

- [ ] **Step 1: Write failing tests.** Unit: `myTasksQuerySchema.parse({})` → `{ assignee: 'me', limit: 200, offset: 0 }`;
      `limit: '501'` rejected. Integration (fixture plus a third org where the member is also a member):
  - `My tasks (me) returns assigned tasks from both workspaces and the caller's personal tasks, newest update first`
  - `assignee=none excludes personal tasks; anyone includes them`
  - `a restricted project's tasks appear only once the member has a project_member row`
  - `a project with Tasks off and another user's personal tasks never appear; the owner's admin sees none of the member's personal tasks`
  - `limit 1 returns hasMore true; offset pages on`
  - `listTasksAcross board=true hides Done older than each project's own retention`
  - `listAccessibleProjectsForUser matches listAccessibleProjects per organization`
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): cross-project task queries for My tasks and All projects`

### Task 5: Routes

**Files:**

- Modify: `server/utils/task-access.ts` (`requireTaskSpace`), `server/utils/task-route.ts` (`loadSpaceRouteTask`),
  `server/utils/task-realtime.ts` (`publishSpaceChanged`), `server/api/tasks/resolve/[ref].get.ts`, and under
  `server/api/tasks/projects/[projectId]/`: `index.get.ts`, `index.post.ts`, `[taskRef]/index.{get,patch,delete}.ts`,
  `[taskRef]/move.post.ts`, `[taskRef]/comments/*`, `[taskRef]/activity.get.ts`, `[taskRef]/links/*`
- Create: `server/api/tasks/projects/[projectId]/[taskRef]/transfer.post.ts`, `server/api/tasks/mine.get.ts`,
  `server/api/tasks/all.get.ts`; generated `server/generated/openapi-routes.ts`
- Test: `tests/task-personal-routes.test.ts`; update `tests/tasks-routes.test.ts`, `tests/task-collab-routes.test.ts` mocks

**Interfaces:**

- `requireTaskSpace(event): Promise<{ session; space: TaskSpace; project: ProjectRow | null; canManage: boolean }>` —
  `personal` → the caller's space (`canManage: true`), else `requireTasksAccess`.
- `loadSpaceRouteTask(event)` → the above plus `task` (404 "Task not found").
- `publishSpaceChanged(space)`; `transfer.post.ts` body `{ to: string }`: from personal → target via
  `requireProjectRole` + Tasks on (403 "Tasks is not enabled for this project"); from a project → `to: 'personal'`
  only (400 otherwise). Responds with the moved `TaskDto`; publishes on both spaces.
- `mine.get.ts` → `{ tasks, projects, hasMore }`; `project` outside the caller's projects → 403.
  `all.get.ts` → same shape over `requireScopedProjects(event, { module: 'tasksEnabled' })`.
- Epic, settings and feedback routes keep `requireTasksAccess`, so `personal` there is 404 "Project not found".

- [ ] **Step 1: Write failing route tests:** `POST projects/personal` creates via `createPersonalTask(u1, body)` with 201
      and publishes on the user channel; `GET projects/personal/ME-1` uses `personalSpace(u1)`; a comment on a personal
      task notifies nobody; `transfer` from personal to a project with Tasks off → 403 and no service call; to a
      project the caller cannot open → the `requireProjectRole` error; from a project to another project → 400;
      `transfer` to personal passes `{ id, canManage }`; `mine` with an unknown project → 403; `all` passes the
      scope's project ids and no personal owner; resolve returns `resolveTaskKey`'s result or 404.
- [ ] **Step 2: Run** `yarn vitest run tests/task-personal-routes.test.ts tests/tasks-routes.test.ts tests/task-collab-routes.test.ts` → FAIL.
- [ ] **Step 3: Implement** with `@openapi` blocks (the `projectId` parameter documents `personal`); `yarn openapi:generate`.
- [ ] **Step 4: Run** the tests and `yarn openapi:check` → PASS.
- [ ] **Step 5: Commit** `feat(tasks): personal, My tasks, All projects and transfer routes`

### Task 6: Verify 03A

- [ ] **Step 1:** Fix any client typecheck fallout of `TaskDto.projectId: string | null` with the smallest change.
- [ ] **Step 2: Run** `yarn typecheck`, task unit tests, `yarn lint`, `yarn format:check`, `yarn openapi:check`,
      `yarn harness:docs`, the task Postgres integration tests, and the tasks Playwright specs twice (regression; 03A
      changes no UI).
- [ ] **Step 3: Commit** fixes: `chore(tasks): verify stage 03A`

---

# Part 03B — UI (next PR, stacked on 03A)

Written against the 03A API; refine file details when 03B starts.

- **B1 Sidebar and Personal page.** `lib/sidebar-nav.ts`: _You_ gets "My tasks" (`/tasks/mine`) and "Personal"
  (`/tasks/personal`) when any accessible project has Tasks on. `pages/tasks/personal.vue`: board/list like a project,
  no assignee/epic filters, realtime on `user:<id>`; register in `nuxt.config.ts` / `middleware/auth.global.ts` if
  `DASHBOARD_PAGE` needs it. Testids `personal-tasks-page`.
- **B2 Task page in the personal space.** `/tasks/ME-3` resolves to `projectId: 'personal'`; hides assignees, epic,
  feedback links; the mention picker shows "Personal tasks can't mention people. Move it to a project first."; comments
  whose author is not the owner show "from <name>"; `TaskActivity` describes the two move kinds; a key that resolved
  to another key replaces the URL.
- **B3 Move dialogs.** "Move to project" (projects with Tasks on, across workspaces) and "Move to personal" (creator or
  admin; confirm text "Other people will lose access"). After a move the page goes to the new key.
- **B4 Quick-create "Personal".** `TaskQuickCreateDialog.vue` destination select: the current project or Personal;
  Personal hides assignees and epic.
- **B5 My tasks page.** `pages/tasks/mine.vue`: starts at assignee=me; filters assignee, project, status, type; group by
  project or status; "Load more" with `offset`; links to `/tasks/<key>?project=<id>` for other workspaces.
- **B6 All projects.** `/tasks` in All projects shows `GET /api/tasks/all` grouped by project instead of the "pick a
  project" notice (`TaskProjectGate`).
- **e2e (`tests/e2e/tasks-personal.spec.ts`):** create a personal task with N; it shows on Personal and My tasks;
  another workspace member and an admin get 404 on its key; My tasks filters; All projects grouping; move personal →
  project (new key, old key redirects) and back.
