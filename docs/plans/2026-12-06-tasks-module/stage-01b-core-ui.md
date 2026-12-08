# Stage 01B — Core UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The first usable Tasks product: a Tasks entry in the sidebar, a per-project board and list at `/tasks`, a full task page at `/tasks/<KEY-N>`, a quick-create dialog on `N`, a small `/tasks/settings` page and the `taskAssigned` notification toggle, all on top of the Stage 01A API.

**Architecture:** Three Options API pages under `pages/tasks/` (registered as dashboard pages), a few focused components in `components/tasks/`, and the logic worth testing (filter query string, board grouping, drag anchors, list sorting, the `N` shortcut guard) as pure helpers in `lib/tasks-view.ts`. Pages bootstrap through `loadActiveProject` like `pages/dashboard/status/index.vue`, call `/api/tasks/projects/:projectId/*`, and refetch on the realtime `tasks.changed` envelope on `project:<id>`. Assignee choices come from the existing `GET /api/projects/:slug/members` (lists exactly who can open the project), so no new endpoint.

**Tech Stack:** Nuxt 3 pages (Options API), shadcn-vue components in `components/ui`, `vue-draggable-plus` (already a dependency), vitest, Playwright.

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Views, Quick-create, Decisions) and the 01B outline in `README.md`. API: `stage-01a-core-api.md`.

## Global Constraints

- Options API only (no `<script setup>`, no `ref`/`computed` from vue) in new components; `<Icon name="lucide:*">`; never edit `components/ui`.
- Loading → `<Skeleton>` shaped like the content; errors → message + Retry; each `v-if` branch a single root element; header actions render from first paint (disabled while loading).
- Pages use `PageContainer` (`full` for the board, `narrow` for the task and settings pages) with `PageHeader` first; no own gutters.
- Board cards use the Veerify card style (the feedback kanban `Card`), not compact rows: key, type, priority, title, assignee avatars.
- Statuses, types, priorities and their labels come from `lib/tasks.ts` (`TASK_STATUSES`, `TASK_STATUS_LABELS`, …); nothing re-declared.
- No "+ Task" in the dashboard header. A "New task" button and a settings gear on the Tasks page; `N` opens quick-create on task pages only, never while typing in an input, textarea, select or contenteditable, and never with Ctrl/Meta/Alt.
- Filters live in the `/tasks` query string: `view=list`, `assignee=me|none|<userId>`, `type=<type>`, `priority=<priority>`; defaults are omitted from the URL.
- Out of scope: epics, comments, mentions, personal tasks, My tasks, All projects view, saved views, timeline, dates, GitHub, command palette.
- Every UI workflow has Playwright coverage (`tests/e2e/tasks.spec.ts`). Conventional Commits, each ending with the `Co-Authored-By` trailer.

## Review Focus

1. A filtered board drag must still place the card correctly: the anchor sent is the visible neighbour above (`beforeId`), else the one below (`afterId`), both from the target column → `moveAnchors` unit tests in Task 1.
2. Pressing `n` in the quick-create title field, a filter select or the task description must type an `n`, not open a dialog → `isQuickCreateKey` unit tests in Task 1.
3. Unknown or stale query values (`?type=epic`, `?assignee=`) must fall back to defaults, not send a 400-ing request → `parseTaskFilters` unit tests in Task 1.
4. A task link from a notification for another project in the workspace must open (the page switches the active project to the task's project) → e2e "opens a task by key" covers same-project; the switch reuses the status page's `POST /api/projects/active` pattern (Task 5).
5. A failed drag (network/400) must put the card back where it was → board reload on move failure in Task 3; covered manually, the e2e asserts persisted order after reload.

---

### Task 1: Pure view helpers

**Files:**

- Create: `lib/tasks-view.ts`
- Test: `tests/tasks-view.test.ts`

**Interfaces:**

- Consumes: `TASK_STATUSES`, `TASK_TYPES`, `TASK_PRIORITIES`, `TaskStatus` from `lib/tasks.ts`.
- Produces:
  - `type TaskFilters = { view: 'board' | 'list'; assignee: string /* '' | 'me' | 'none' | userId */; type: TaskType | ''; priority: TaskPriority | '' }`
  - `parseTaskFilters(query: Record<string, unknown>): TaskFilters` — invalid/non-string values become defaults (`board`, `''`).
  - `taskFiltersToQuery(filters: TaskFilters): Record<string, string>` — omits defaults.
  - `taskListParams(filters: TaskFilters): Record<string, string>` — API query for `GET /api/tasks/projects/:id`: `assignee`/`type`/`priority` when set, plus `board: '1'` when `view === 'board'`.
  - `groupBoardColumns<T extends { status: TaskStatus; position: number }>(tasks: T[]): Record<TaskStatus, T[]>` — every status present, each sorted by `position`.
  - `moveAnchors(column: { id: string }[], index: number): { beforeId: string | null; afterId: string | null }` — `column` is the target column after the drop with the moved card at `index`; `beforeId` = card above, else `null`; `afterId` = card below only when there is no card above.
  - `type TaskSortKey = 'key' | 'title' | 'type' | 'status' | 'priority' | 'updatedAt'`; `sortTasks<T>(tasks: T[], key: TaskSortKey, direction: 'asc' | 'desc'): T[]` — new array; `key` sorts by `number`, `status`/`priority`/`type` by their constant order (priority `none` lowest), `title` by `localeCompare`, `updatedAt` by ISO string.
  - `isQuickCreateKey(event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; defaultPrevented?: boolean; target: EventTarget | null }): boolean` — `key` is `n`/`N`, no modifier, not prevented, target not editable (reuse `isSupportShortcutEditableTarget` from `lib/support-keyboard-shortcuts.ts`).

- [ ] **Step 1: Write failing tests** in `tests/tasks-view.test.ts`:
  - `parseTaskFilters({})` → `{ view: 'board', assignee: '', type: '', priority: '' }`; `parseTaskFilters({ view: 'list', assignee: 'me', type: 'bug', priority: 'high' })` round-trips; `{ type: 'epic', priority: ['high'], view: 'grid' }` → defaults.
  - `taskFiltersToQuery(parseTaskFilters({}))` → `{}`; list + me → `{ view: 'list', assignee: 'me' }`.
  - `taskListParams` board → includes `board: '1'`; list → no `board`.
  - `groupBoardColumns` returns all five keys and sorts by position.
  - `moveAnchors([{id:'a'},{id:'m'},{id:'b'}], 1)` → `{ beforeId: 'a', afterId: null }`; `moveAnchors([{id:'m'},{id:'b'}], 0)` → `{ beforeId: null, afterId: 'b' }`; `moveAnchors([{id:'m'}], 0)` → both null.
  - `sortTasks` by priority asc puts `none` before `urgent`; by key desc orders numbers 3,2,1; does not mutate its input.
  - `isQuickCreateKey`: `n` on body → true; `N` → true; `n` with `ctrlKey` → false; on an `INPUT`, `TEXTAREA`, `SELECT` and an `isContentEditable` element → false; `m` → false.
- [ ] **Step 2: Run** `yarn vitest run tests/tasks-view.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** `lib/tasks-view.ts`.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(tasks): view helpers for filters, board columns and ordering`

### Task 2: Navigation and page registration

**Files:**

- Modify: `lib/sidebar-nav.ts`, `components/sidebar/AppSidebar.vue`, `lib/route-guard.ts`, `nuxt.config.ts`
- Test: `tests/sidebar-nav.test.ts`, `tests/route-guard.test.ts`

**Interfaces:**

- Produces:
  - `SidebarNavItem.subItems?: SidebarNavItem[]` — filtered by `getVisibleNavGroups` with the same `isNavEntryVisible` rule; rendered by `AppSidebar` as a `SidebarMenuSub` under the item.
  - Project group item after Status: `{ title: 'Tasks', url: '/tasks', icon: 'lucide:square-check-big', module: 'tasksEnabled', subItems: [{ title: 'Settings', url: '/tasks/settings', icon: 'lucide:settings', hideInAllProjects: true }] }`. Tasks itself stays visible in All projects (the page explains that All projects comes later).
  - `/tasks` in `PROTECTED_ROUTES` and `PUBLIC_HOST_APP_ROUTES`; `tasks` in `DASHBOARD_PAGE`.

- [ ] **Step 1: Write failing tests:** sidebar — with `tasksEnabled` the project items end with `Tasks` and its sub-items are `['Settings']`; in All projects Tasks shows with no sub-items; without the tool there is no Tasks. Route guard — `isProtectedRoute('/tasks')`, `isProtectedRoute('/tasks/VEER-1')` true; `resolvePublicHostRedirect('/tasks/settings') === '/'`.
- [ ] **Step 2: Run** `yarn vitest run tests/sidebar-nav.test.ts tests/route-guard.test.ts` → FAIL.
- [ ] **Step 3: Implement** the nav entry, the sub-item filtering, the sidebar rendering, the route lists and `DASHBOARD_PAGE`.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(tasks): Tasks in the sidebar and protected task routes`

### Task 3: Tasks page — board, list, filters, live refresh

**Files:**

- Create: `pages/tasks/index.vue`, `components/tasks/TaskCard.vue`, `components/tasks/TaskMeta.vue` (type icon + priority badge, shared by card, list and task page), `components/tasks/TaskAssignees.vue` (avatar stack), `components/tasks/TaskProjectGate.vue` (no-project / All projects / tool-off / error states, shared by the three pages)
- Test: `tests/e2e/tasks.spec.ts` (created here, extended in Tasks 4–6)

**Interfaces:**

- Consumes: Task 1 helpers; `GET /api/tasks/projects/:projectId?…` → `TaskDto[]`; `POST /api/tasks/projects/:projectId/:taskId/move` `{ status, beforeId, afterId }`; `GET /api/projects/:slug/members` → `{ members: { userId, name, image }[] }`.
- Produces:
  - `TaskProjectGate` props `{ state: 'none' | 'all' | 'disabled' | null, isAdmin: Boolean, error: String }`, emits `retry`; testids `tasks-all-projects`, `tasks-disabled`.
  - Page testids: `tasks-page`, `tasks-new`, `tasks-settings-link`, `tasks-view-board`, `tasks-view-list`, `tasks-filter-assignee`, `tasks-filter-type`, `tasks-filter-priority`, `tasks-board`, `tasks-column-<status>`, `task-card-<KEY-N>`, `tasks-list`, `tasks-list-row-<KEY-N>`, `tasks-sort-<key>`.
  - Card click → `/tasks/<KEY-N>` with `query: { from: <current /tasks fullPath> }`.
  - Bootstrap order and 403 "not enabled" detection as the status page. Realtime: subscribe `project:<id>`, on `tasks.changed` for this project refetch quietly; on reconnect refetch. Filter change → `router.replace({ query })` and refetch (watch `$route.query`).
  - Drag (`VueDraggable`, group `tasks`, `data-status` per column, `@end`) → `moveAnchors` → POST move; on failure toast and reload.

- [ ] **Step 1: Write the e2e** (serial, own project like `status-monitors.spec.ts`): `tasks is gated by the project tool switch` (page shows `tasks-disabled`, API 403; after `PUT /api/projects/:slug {settings:{tasksEnabled:true}}` the empty board shows) and `a card dragged to another column stays there after reload` (create task via API, drag `task-card-KEY-1` onto `tasks-column-in_progress`, reload, card is inside that column).
- [ ] **Step 2: Run** `PLAYWRIGHT_FORCE=1 npx playwright test tests/e2e/tasks.spec.ts` → FAIL (no page).
- [ ] **Step 3: Implement** the page and components. List view: a table (Key, Title, Type, Status, Priority, Updated, Assignees) with clickable header sort via `sortTasks`, includes Done (no `board=1`).
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(tasks): tasks board and list with filters and live refresh`

### Task 4: Quick-create dialog

**Files:**

- Create: `components/tasks/TaskQuickCreateDialog.vue`
- Modify: `pages/tasks/index.vue`
- Test: `tests/e2e/tasks.spec.ts`

**Interfaces:**

- Consumes: `POST /api/tasks/projects/:projectId` `{ title, type, priority, status, assigneeIds }` → 201 `TaskDto`; `isQuickCreateKey`.
- Produces: `TaskQuickCreateDialog` props `{ open: Boolean, projectId: String, members: Array, defaultStatus: String }`, emits `update:open`, `created(task)`; testids `task-create-dialog`, `task-create-title`, `task-create-type`, `task-create-priority`, `task-create-status`, `task-create-assignee-<userId>`, `task-create-submit`. Enter in the title submits; toast "Created KEY-N". The page opens it from `tasks-new` and from a `keydown` listener on `document` (removed on unmount), only when the page is ready and no dialog is already open.

- [ ] **Step 1: Write the e2e** `pressing N creates a task that appears on the board as KEY-1`: press `n` on the page body, fill title, submit, `task-card-<KEY>-1` visible in `tasks-column-backlog`; pressing `n` inside the title field types `n`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): quick-create dialog on N and the New task button`

### Task 5: Task page

**Files:**

- Create: `pages/tasks/[key].vue`
- Test: `tests/e2e/tasks.spec.ts`

**Interfaces:**

- Consumes: `GET /api/tasks/resolve/:ref` → `{ projectId, taskId, key }`; `GET/PATCH/DELETE /api/tasks/projects/:projectId/:taskRef`; members endpoint.
- Produces: Resolve first; when `projectId` differs from the active project, `POST /api/projects/active`, clear the bootstrap cache and dispatch `veerify:active-project-changed` (status page pattern). Fields save on change/blur via PATCH (title, description, type, status, priority, assignees), with a toast on error: selects and assignees show the stored value again, typed title/description text stays for a retry. Shows "Created by <member name or 'Someone'> · <date>". Delete with a confirm dialog, then back. Back link = `route.query.from` when it starts with `/tasks`, else `/tasks`. Unknown key → "Task not found" card with a link to `/tasks`. `N` opens quick-create here too. Testids `task-page`, `task-back`, `task-title`, `task-description`, `task-type`, `task-status`, `task-priority`, `task-assignee-<userId>`, `task-delete`, `task-delete-confirm`, `task-not-found`.

- [ ] **Step 1: Write the e2e** `open a task from a filtered list, rename it and go back with filters kept`: go to `/tasks?view=list&priority=high` (task created with priority high), click the row, see `task-page`, change `task-title`, blur, wait for save, click `task-back`, URL still has `view=list&priority=high` and the row shows the new title. Also `an unknown key shows not found`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): full task page with editing and delete`

### Task 6: Tasks settings page and notification toggle

**Files:**

- Create: `pages/tasks/settings.vue`
- Modify: `components/settings/SettingsNotifications.vue`
- Test: `tests/e2e/tasks.spec.ts`

**Interfaces:**

- Consumes: `GET/PUT /api/tasks/projects/:projectId/settings` (`{ key, doneRetentionDays }`; PUT admin only, 409 on a used key, 400 on a bad key).
- Produces: Key input (uppercased as typed, validated client-side with `TASK_KEY_PATTERN`) and retention number (1–365); Save disabled when unchanged or invalid; non-admins see read-only inputs and "Only project admins can change task settings". Back link to `/tasks`. All projects → gate notice. Testids `tasks-settings-page`, `tasks-settings-key`, `tasks-settings-retention`, `tasks-settings-save`, `tasks-settings-readonly`. Notifications: a "Tasks" section with "Task assigned" (`taskAssigned`, testid `pref-task-assigned`) after Inbox, default `true`.

- [ ] **Step 1: Write the e2e** `an admin changes the task key and cards use it`: settings page, set key `E2E<n>`, save, board card reads `<newkey>-1`; and `the notification settings show a task assigned toggle`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): tasks settings page and assignment notification toggle`

### Task 7: Verify the stage

- [ ] **Step 1: Run** `yarn typecheck`, `yarn test`, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, and `PLAYWRIGHT_FORCE=1 npx playwright test tests/e2e/tasks.spec.ts` → pass (note known pre-existing Windows failures).
- [ ] **Step 2: Commit** any formatting or doc fixes: `chore(tasks): format`
