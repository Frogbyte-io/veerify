# Stage 04 — Saved views and Timeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saved views as tabs on the project Tasks page, All projects and My tasks (Only me / Everyone in the
workspace, creator and workspace admins edit), and a Timeline layout with start and due dates.

**Architecture:** Stage 04 is over the ~3000-line budget for one PR (a table, a view service with its own access
rules, five routes, shared view-state helpers, a tab bar on three pages, plus a date migration, date fields through
the task API and page, timeline maths, a drag-and-resize timeline on three pages and Playwright for all of it), so it
ships as two stacked PRs split by feature, not by server/UI:

- **04A — saved views** (`agent/TASKS-04-views`, this PR): `task_view` table, view service and routes, the view-state
  helpers, the tab bar with save / rename / share / delete / duplicate / reset on all three pages, `?view=` deep links,
  Playwright.
- **04B — timeline** (`agent/TASKS-04B-timeline`, stacked on 04A): `task.start_date` / `task.due_date`, dates in
  `TaskDto` and the create/update API (start ≤ due), plain date fields on the task page, the `timeline` layout (week or
  month scale, grouped by epic, assignee or project, drag to move, drag an edge to resize, undated tasks beside it to
  drop on), Playwright.

A view is **a saved query, not a list**: its config is the page's own filter state (the same keys as the page's URL),
stored per scope. The page shows `base` (the view's config, or the scope's default for the first tab) overridden by
whatever the URL carries, so a local change is just a URL that differs from the view. "Me" stays the literal `me` and
the task queries resolve it to whoever is looking; tasks still come from the existing list routes, so a shared view
never shows a task its viewer cannot open.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, vitest (unit + `tests/integration`), Playwright,
Options API pages and components.

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Saved views; Views → Timeline, My tasks, All projects;
Decisions). Base: `stage-01a-core-api.md`, `stage-01b-core-ui.md`, `stage-02-collab.md`, `stage-03-personal.md`.

## Decisions (builder's call, recorded here)

- **Workspace of a view:** a project view belongs to its project's workspace; an All projects or My tasks view to the
  workspace active when it was made. Tabs list the active workspace's views (`GET /api/tasks/views?scope=…`), so My
  tasks shows other views after a workspace switch. A shared `mine` view shows each viewer their own tasks.
- **Who sees a view:** a member of its workspace, and either its owner or it is `workspace`-visible, and for a project
  view someone who can open the project now with Tasks on. Anyone else gets **404** (private views and other workspaces are not
  revealed). Who edits (save config, rename, change visibility, delete): the owner, or a workspace owner/admin for a
  shared view; anyone else who can see it gets **403** "Only the view's creator or a workspace admin can change it".
  Admins never see someone's private view.
- **Config:** `{ layout, grouping, filters, properties }`, canonicalised per scope by one shared helper
  (`lib/task-views.ts`) on the server (unknown keys and bad values fall back to the scope default) and the client.
  - `project`: layout `board | list`; grouping `none`; filters `assignee` (`me`, `none`, a user id), `type`,
    `priority`, `epic` (`none` or an epic id).
  - `all`: layout `list`; grouping `project`; filters `assignee`, `type`, `priority`.
  - `mine`: layout `list`; grouping `project | status`; filters `assignee` (`me | anyone | none`, default `me`),
    `project` (an id or `personal`), `status`, `type`.
  - `properties` is stored (known names only) but 04A has no picker for it; layouts get `timeline` in 04B.
- **URL:** `?view=<id>` names the view; every other key is an override of the view (`''` clears a value the view set).
  The board's layout key is renamed from `view` to `layout` (`?layout=list`) so `view` can name saved views (the
  module is not on `main`, so no stored links break). An unknown or invisible view id is dropped from the URL with a
  "This view is not available" toast and the default tab shows. A link to a project view opens the view's own
  project (the link carries none); switching project or All projects drops the open view quietly.
- **All projects** filters move into the URL (they were local state), the same way as the board, so views and deep
  links work there.
- **Tabs:** the first tab is the default ("All tasks", "All projects", "Assigned to me"), then views by `position`
  (appended on create), then "+ View". Reordering is skipped (not cheap with the current tab bar). Views are not in the
  sidebar. No realtime for views: the list is read when the page (or project) loads, and a 404/403 on save reloads it.
- **Limits:** name 1–60 characters; 50 views per owner per scope (and per project) is plenty — 400 beyond it.

## Global Constraints

- `createError()` for every server error with `data: createErrorResponse(ErrorCode.X, msg)`; success via
  `createSuccessResponse(data)`; POST that creates returns 201.
- Every route file has an `@openapi` block (tags `[Tasks]`, the cookie/API-key sentence, `security` list); then
  `yarn openapi:generate`; `yarn openapi:check` passes.
- Schema changes only via `yarn db:generate` (next migration `0084`), then `yarn db:migrate`. Never hand-edit SQL.
- Options API only, `<Skeleton>` while loading, `components/ui` untouched, every UI workflow in Playwright.
- Out of scope: due grouping, overdue, reminders, recurrence, following (Stage 05), GitHub, command palette,
  reordering views, a view as a project's default page.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A private view must be invisible to everyone but its owner, workspace admins included: list, get, patch and delete
   by id are 404 → integration tests in Task 2, Playwright in Task 6.
2. Only the owner or a workspace admin may change a shared view; another member who can see it gets 403 and the view
   is unchanged → integration tests in Task 2, route tests in Task 3, Playwright in Task 6.
3. Views never cross workspaces: an outsider gets 404 by id, lists never include another workspace's views, and a
   project view is 404 for a member who cannot open the restricted project (and disappears when access is removed) →
   integration tests in Task 2.
4. A shared view is a query: the tasks behind it come from the viewer's own list routes, `me` means the viewer, and a
   view's filters can never widen access (e.g. a `mine` view naming a project the viewer cannot open is a 403 from
   `/api/tasks/mine`, not data) → unit tests in Task 1, Playwright in Task 6.
5. Stale UI: switching project or tab while views or tasks load must not apply the old answer; a local change shows
   Reset; Save after the view was deleted elsewhere reloads the tabs → request guards in Tasks 4–5, Playwright in Task 6.

---

# Part 04A — saved views (this PR)

### Task 1: View state helpers

**Files:**

- Create: `lib/task-views.ts`
- Modify: `lib/tasks-view.ts` (`TaskFilters.view` → `layout`; `parseTaskFilters` and `parseMyTaskFilters` become
  wrappers over `lib/task-views.ts`; `taskFiltersToQuery` and `myTaskFiltersToQuery` are removed, pages write the URL
  with `viewQuery`), `pages/tasks/index.vue`, `tests/e2e/tasks.spec.ts` (`?layout=list`)
- Test: `tests/task-views.test.ts`, update `tests/tasks-view.test.ts`

**Interfaces:**

- `TASK_VIEW_SCOPES = ['project', 'all', 'mine']`, `TASK_VIEW_VISIBILITIES = ['private', 'workspace']`,
  `TASK_VIEW_LAYOUTS = ['board', 'list']`, `TASK_VIEW_GROUPINGS = ['none', 'project', 'status']`,
  `TASK_VIEW_PROPERTIES`, `TASK_VIEW_NAME_MAX = 60`, `DEFAULT_VIEW_LABELS` (`All tasks`, `All projects`, `Assigned to me`).
- `type ViewState = Record<string, string>` — the flat page state (`layout`, `group`, filter keys).
- `type TaskViewConfig = { layout; grouping; filters: Record<string, string>; properties: string[] }`.
- `defaultViewState(scope)`; `viewStateFromConfig(scope, config: unknown): ViewState` (canonical);
  `viewConfigFromState(scope, state): TaskViewConfig`; `parseViewConfig(scope, raw: unknown): TaskViewConfig`.
- `applyViewQuery(scope, base: ViewState, query): ViewState` — base overridden by every known key present in the
  query (`''` included); an invalid value keeps the base value.
- `viewQuery(scope, state, base, viewId: string | null): Record<string, string>` — `view` plus the keys that differ
  from base (`''` for a cleared value).
- `changedViewKeys(scope, state, base): string[]` (a view is modified when non-empty).

- [ ] **Step 1: Write failing tests:** default states per scope (`mine` → `assignee: 'me', group: 'project'`);
      `parseViewConfig('project', { layout: 'timeline', filters: { type: 'nope', epic: 'e1', x: '1' } })` →
      board layout, type `''`, epic `e1`, no `x`; `applyViewQuery` with `type=''` clears a view's `type: 'bug'`;
      an invalid `priority=zzz` keeps the base; `viewQuery` emits only differences plus `view`, and round-trips
      through `applyViewQuery`; `changedViewKeys` is empty for an unchanged view and lists `assignee` after a change;
      `mine` `assignee=me` stays literal `me`; `tests/tasks-view.test.ts` uses `layout`.
- [ ] **Step 2: Run** `yarn vitest run tests/task-views.test.ts tests/tasks-view.test.ts` → FAIL.
- [ ] **Step 3: Implement**; the board writes `?layout=list`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): view state helpers and the layout query key`

### Task 2: `task_view` table and view service

**Files:**

- Modify: `server/database/schema/tasks.ts`
- Generated: `server/database/migrations/0081_*.sql` + snapshot/journal
- Create: `server/services/tasks/views.ts`
- Test: `tests/integration/task-views.test.ts`

**Interfaces:**

- `taskView` (`task_view`): `id` text PK; `organizationId` FK→organization cascade not null; `projectId` FK→project
  cascade null; `scope` text not null; `ownerUserId` FK→user cascade not null; `visibility` text not null default
  `private`; `name` text not null; `config` jsonb not null; `position` double not null; `createdAt`, `updatedAt`.
  Checks: scope in (`project`,`all`,`mine`); visibility in (`private`,`workspace`); `(scope = 'project') = (project_id
is not null)`. Index `(organization_id, scope, project_id)`.
- `views.ts`:
  - `type TaskViewDto = { id; organizationId; projectId; scope; ownerUserId; ownerName; visibility; name; config; position; createdAt; updatedAt; canEdit: boolean }`.
  - `listTaskViews(userId, target: { organizationId: string; scope: 'all' | 'mine' } | { project: ProjectRow }): Promise<TaskViewDto[]>`
    (caller has checked access to the target).
  - `getTaskView(userId, viewId): Promise<TaskViewDto | null>` — null unless visible (rules above).
  - `createTaskView(userId, target, input: { name; visibility; config }): Promise<TaskViewDto>` — config
    canonicalised, `position` = max + 1 in the tab set, 400 past 50.
  - `updateTaskView(userId, viewId, patch: { name?; visibility?; config? })` and `deleteTaskView(userId, viewId)` —
    404 when not visible, 403 when visible but not editable.

- [ ] **Step 1: Write failing integration tests** (`taskFixture` plus a restricted project and a second member):
  - `a private view is listed and readable only for its owner; the workspace owner gets null and 404 on patch/delete`
  - `a shared view is listed for every workspace member with canEdit only for its creator and workspace admins`
  - `a member who did not create a shared view gets 403 on patch and delete and the view is unchanged`
  - `a workspace admin can rename, re-share and delete a member's shared view`
  - `an outsider from another workspace gets null for a shared view by id and never sees it listed`
  - `a shared project view of a restricted project is hidden from a member without access and shows once they have it`
  - `all and mine views are listed per workspace and scope; a project's views only for that project`
  - `config is canonicalised on create and update (unknown keys dropped, bad values defaulted)`
  - `new views are appended by position; the 51st view of one owner in one tab set is 400`
- [ ] **Step 2: Run** `npx vitest run -c vitest.integration.config.ts tests/integration/task-views.test.ts` → FAIL.
- [ ] **Step 3: Implement**; `yarn db:generate` → one `0081_*.sql` with only the table; `yarn db:migrate`.
- [ ] **Step 4: Run** it and the other `task-*.test.ts` integration files → PASS.
- [ ] **Step 5: Commit** `feat(tasks): saved task views with private and workspace visibility`

### Task 3: View routes

**Files:**

- Create: `server/api/tasks/views/index.get.ts`, `server/api/tasks/views/index.post.ts`,
  `server/api/tasks/views/[viewId].get.ts`, `server/api/tasks/views/[viewId].patch.ts`,
  `server/api/tasks/views/[viewId].delete.ts`; generated `server/generated/openapi-routes.ts`
- Modify: `server/utils/task-input.ts`
- Test: `tests/task-view-routes.test.ts`, `tests/task-input.test.ts`

**Interfaces:**

- `task-input.ts`: `taskViewListQuerySchema { scope; projectId? }` (projectId required for `project`, refused
  otherwise); `createTaskViewSchema { scope; projectId?; name (trimmed 1..60); visibility default private; config }`;
  `updateTaskViewSchema` (name, visibility, config; at least one). `config` is a loose object (layout, grouping,
  `filters` record of strings ≤ 200, `properties` ≤ 20) that the service canonicalises.
- Target resolution: `project` → `requireProjectRole` + Tasks on (403 "Tasks is not enabled for this project");
  `all` / `mine` → `requireAuthWithOrganization` (the active workspace).
- `GET` list → `TaskViewDto[]`; `POST` → 201; `GET/PATCH/DELETE [viewId]` → the service's 404/403.

- [ ] **Step 1: Write failing tests:** schema: `project` without `projectId` and `mine` with one are 400, a 61-char
      name is 400, `updateTaskViewSchema.parse({})` fails; routes: list `project` calls `requireProjectRole` and
      refuses a project with Tasks off before the service; list `mine` uses the active organization; POST returns 201
      with the service result; PATCH passes `session.user.id` and the body; GET of a null view is 404.
- [ ] **Step 2: Run** `yarn vitest run tests/task-view-routes.test.ts tests/task-input.test.ts` → FAIL.
- [ ] **Step 3: Implement** with `@openapi` blocks; `yarn openapi:generate`.
- [ ] **Step 4: Run** the tests and `yarn openapi:check` → PASS.
- [ ] **Step 5: Commit** `feat(tasks): saved view routes`

### Task 4: Tab bar and the project Tasks page

**Files:**

- Create: `components/tasks/TaskViewTabs.vue` (tab bar and its save / duplicate / edit dialog), `lib/task-views-mixin.ts`
- Modify: `pages/tasks/index.vue`

**Interfaces:**

- `task-views-mixin.ts` (host supplies `taskViewTarget()` → `{ scope, projectId? }` or null, and
  `syncViewState()`): data `taskViews`, `taskViewsLoaded`, `taskViewsRequest`; computed `activeViewId`
  (`$route.query.view`), `activeTaskView`, `viewBase`; methods `loadTaskViews({ quiet })` (request counter + target
  guard; drops an unknown `view` from the URL, with a toast unless quiet), `viewStateFromRoute()`, `viewChanged(state)`,
  `writeViewState(state)`, `selectTaskView(id)`, `resetTaskView()`, `onTaskViewSaved(view, { keepQuery })`,
  `onTaskViewDeleted(id)`.
- `TaskViewTabs` props `scope`, `projectId`, `views`, `activeView`, `state`, `changed`; emits `select`, `reset`,
  `saved`, `deleted`, `stale`. Testids `task-view-tabs`, `task-view-tab-default`, `task-view-tab-<id>`,
  `task-view-add`, `task-view-reset`, `task-view-save`, `task-view-duplicate`, `task-view-edit`,
  `task-view-readonly` ("Duplicate to save your own"); dialog (create, duplicate, rename/share, delete): name,
  visibility radios "Only me" / "Everyone in the workspace"; testids `task-view-dialog`, `task-view-name`,
  `task-view-visibility-private|workspace`, `task-view-submit`, `task-view-delete`, `task-view-delete-confirm`.
- `index.vue`: filters come from `applyViewQuery('project', viewBase, query)`; the first load waits for the views
  when `?view=` is set; `project.id` changes reload the views; tab bar above the filters (not in All projects mode,
  where `TaskAllProjects` shows its own).

- [ ] **Step 1:** Implement the mixin and components; wire the board. Unit-test nothing new here (the helpers carry
      the logic); the e2e in Task 6 covers the workflow.
- [ ] **Step 2: Run** `yarn typecheck`, `yarn lint` → PASS.
- [ ] **Step 3: Commit** `feat(tasks): saved view tabs on the project Tasks page`

### Task 5: All projects and My tasks

**Files:**

- Modify: `components/tasks/TaskAllProjects.vue` (filters from the URL via `applyViewQuery('all', …)`), `pages/tasks/mine.vue`

- [ ] **Step 1:** Wire both with the mixin; All projects filters now live in the URL; My tasks' default tab is
      "Assigned to me".
- [ ] **Step 2: Run** `yarn typecheck`, `yarn lint`, the tasks unit tests → PASS.
- [ ] **Step 3: Commit** `feat(tasks): saved view tabs on All projects and My tasks`

### Task 6: Playwright and verification

**Files:**

- Create: `tests/e2e/tasks-views.spec.ts`

- [ ] **Step 1: Write the spec** (serial, `test.slow()` on the first test):
  - `save a private view and a shared one on the project board` — filter priority high, "+ View" → "Only me"; filter
    type bug, "+ View" → "Everyone in the workspace"; both tabs show; switching tabs applies their filters.
  - `a second member sees only the shared view, cannot save it, and can duplicate it` — `createWorkspaceMember`;
    private view id is 404 by API and `?view=<private id>` drops to the default tab; shared tab shows
    "Duplicate to save your own" after a filter change; Duplicate creates their own view they can save.
  - `Reset after a local change` — change a filter on a view: Reset appears, the URL carries the override; Reset
    restores the view's filters.
  - `?view= deep link` — a fresh page at `/tasks?view=<id>` selects the tab and applies its filters; the same for
    `/tasks/mine?view=<id>` and All projects.
  - `the creator saves changes, renames and deletes a shared view`.
- [ ] **Step 2: Run** `PLAYWRIGHT_FORCE=1 npx playwright test tests/e2e/tasks*.spec.ts` twice → PASS.
- [ ] **Step 3: Run** `yarn typecheck`, task unit tests, `yarn lint`, `yarn format:check`, `yarn openapi:check`,
      `yarn harness:docs`, the task Postgres integration tests.
- [ ] **Step 4:** Fresh reviewer subagent over the 04A diff (authorization, stale UI); fix important findings.
- [ ] **Step 5: Commit** `test(tasks): Playwright for saved views` (and `fix(tasks): …` for review findings).

---

# Part 04B — timeline (next PR, stacked on 04A)

Written against the 04A code; refine file details when 04B starts.

## 04B decisions (builder's call, recorded here)

- **Dates are plain calendar dates.** `start_date` / `due_date` are Postgres `date` (mode string, `YYYY-MM-DD`), never
  converted through a timestamp; the DB check `start_date <= due_date` (when both are set) backs the API check. A
  patch with only one side is checked against the stored other side inside the task space lock. `null` clears a
  side. Transfers between personal and a project keep both dates (they never touch them). Dates are allowed on
  personal tasks.
- **Activity:** one `dates_changed` entry per write that changes either date, `data: { from: { startDate, dueDate }, to:
{ startDate, dueDate } }`, shown as "set the dates to 3 Dec 2026 – 9 Dec 2026" / "set the due date to 9 Dec 2026" /
  "cleared the due date" / "cleared the dates".
- **Not in 04B:** dates on cards, in the list layout and in quick-create, and anything about overdue (all Stage 05
  with due grouping).
- **View state.** Every scope gets `layout` with `timeline` (project `board | list | timeline`, All projects and My
  tasks `list | timeline`; their layout was fixed before). Two new keys, saved with the view under
  `config.timeline = { scale, lanes }` and carried in the URL as `scale` (`week` default, `month`) and `lanes`
  (project `epic` default or `assignee`; All projects and My tasks `project` default or `assignee`). My tasks' list
  `group` (project/status) stays for the list layout only. `layout: 'timeline'` is now kept by `parseViewConfig` (04A's Task 1 test
  used it as the example of an unknown layout; that test now uses `gantt`). The visible date window is not view state: the timeline
  opens on the week (or month) of today and previous/next/today only move it locally.
- **Ranges.** Week: 14 days from the Monday of the anchor's week. Month: 42 days (6 weeks) from the Monday on or
  before the 1st of the anchor's month; previous/next move a week (week scale) or a calendar month (month scale).
  Today is the viewer's browser timezone (`todayInZone`).
- **Bars.** One row per task inside its lane; a task with only a start or only a due date is a one-day bar. Only
  tasks overlapping the window are drawn ("N scheduled outside this range" below). Grouped by assignee, a task with
  two assignees has a row in each lane; "Unassigned" / "No epic" lanes come last, "Personal" first for projects.
  On the Personal page (no epics or assignees) the timeline has a single lane and no lane picker.
- **Dragging** is plain pointer events (no drag library, no HTML5 drag and drop): a bar body moves both dates set
  on it by whole days; an edge handle changes that side only, never past the other side, and a one-sided task gets
  both dates from an edge drag (its single day becomes the fixed side). Releasing PATCHes `startDate` / `dueDate`;
  the bar keeps the new place until the answer comes (rolled back with a toast on error). A press without movement
  opens the task. Dropping an Unscheduled row on any day of the grid sets start = due = that day; the lane it is
  dropped on does not change epic, assignee or project.
- **Which tasks.** The project timeline reads the board's list (`board=1`: Done past retention left out); All
  projects and My tasks reuse their list layout's paged lists (Load more stays). Writes go through the existing
  task PATCH route (task space lock, `tasks.changed` realtime); the project page holds refetches while a date write
  is in flight, like a card move.

- **B1 Dates.** `task.start_date`, `task.due_date` (`date`, nullable, mode string) and a check
  `start_date <= due_date` when both are set (migration `0085`). `TaskDto.startDate` / `dueDate`; `createTaskSchema` /
  `updateTaskSchema` take `startDate` / `dueDate` (`calendarDate` or null) with a refine start ≤ due, and the service
  checks the stored pair on a one-sided patch (400 "The start date must be on or before the due date"). Activity
  `dates_changed`. Integration tests for start ≤ due on create, on a one-sided patch, and clearing.
- **B2 Task page.** Plain `<input type="date">` fields Start and Due (personal tasks too), saved on change; Stage 05
  adds due grouping and reminders.
- **B3 Timeline helpers** (`lib/task-timeline.ts`, pure, calendar dates as `YYYY-MM-DD` strings with UTC arithmetic
  only, never `new Date(local)`): `addDays`, `diffDays`, `timelineRange(scale, anchor)` (week: Monday-based 14 days;
  month: 6 weeks), `barSpan(task, range)` (start-only and due-only tasks are one day), `dragDates(task, deltaDays,
edge: 'move' | 'start' | 'end')` (an edge never crosses the other), `dropDates(day)` → start = due = day,
  `dayFromOffset(px, dayWidth)`, `groupTimeline(tasks, by: 'epic' | 'assignee' | 'project')`, `todayInZone()`.
  Unit tests incl. month ends, leap day and a timezone west of UTC.
- **B4 Timeline layout.** `layout: 'timeline'` in `TASK_VIEW_LAYOUTS` for all three scopes; `TaskTimeline.vue` (plain
  DOM/CSS grid, pointer events; no chart library): week/month toggle, previous/next/today, group select, bars with
  move and edge handles that PATCH `startDate`/`dueDate` on release with an epoch guard, an "Unscheduled" list beside
  it whose rows drag onto a day. A toggle next to Board/List on the project page, and a List/Timeline toggle on All
  projects and My tasks.
- **e2e (`tests/e2e/tasks-timeline.spec.ts`):** drag a bar moves both dates and persists after reload; drag the right
  edge changes only the due date; drag an undated task onto a day sets start = due = that day; a timeline view saved
  as a tab reopens on the timeline.
