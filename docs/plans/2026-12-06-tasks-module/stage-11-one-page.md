# Stage 11 — One Tasks page with views Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Tasks page, `/tasks`. Which tasks it shows is set by a **view**; "project" is only a filter. My tasks,
All projects, a project's Tasks page and Personal stop being separate places and become views and filters on that page.
Saved views become one kind. A new **People board** layout assigns by moving cards. Tapping a task opens it beside the
list (desktop) or full screen (phone). New tasks start with the description, and the title follows (first sentence, or
the workspace's AI). A built-in **No project** holds team work that fits no project.

**Architecture:** four stacked PRs (the user suggested three; the UI is over the ~3000-line limit, so it is split in
two):

- **11A — Server** (`agent/TASKS-11A-views-server`): the one view config (pure), built-in views with per-user and
  workspace defaults, one task list endpoint for the page, counts, the No project workspace project, assignee deltas
  (`addAssigneeIds` / `removeAssigneeIds`), move-and-assign in one step. **Additive only**: the current pages keep
  working on it unchanged, so 11A can merge on its own.
- **11B — The page** (`agent/TASKS-11B-one-page`): the migration of every saved view to the one kind (it changes the
  views API the old pages read, so it ships with the page that replaces them), `/tasks` rebuilt on 11A: views sidebar
  (desktop) and views sheet (phone), filter chips, "Save as view", List / Board / Timeline over the one endpoint, old
  URLs redirected, sidebar navigation reduced to one Tasks item, swipe left = Assign.
- **11C — People board and task detail** (`agent/TASKS-11C-people-detail`): the People board layout, the Assign sheet,
  personal → someone (project pick, then move and assign), and the task detail panel / full-screen view with Mark done
  and a pinned comment composer, extracted from `/tasks/[key]`.
- **11D — New task, description first, AI titles** (`agent/TASKS-11D-ai-titles`): the first-sentence title helper, the
  title suggestion endpoint on the workspace's LLM key, and the description-first quick-create.

**Base:** Stage 09 (`agent/TASKS-09A-quick-actions` → `agent/TASKS-09B-board-mobile`) and Stage 10
(`agent/TASKS-10-move-projects`), merged to `main` before 11A's code starts. 11A is cut from `main` after those merges.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, vitest (unit + `tests/integration`), Playwright on
a production build (phone 390 px with `hasTouch`, desktop 1280 px), Options API pages and components, `components/ui`
untouched, the existing LLM layer (`server/services/llm`, `server/services/marketing/llm-call.ts`, `llm-budget.ts`).

**Spec:** the user's brief for Stage 11 (2026-12-09) and the clickable prototype it was agreed on (its "Agreed",
"Personal vs. No project" and "New questions" sections are part of the spec, summarised under User decisions below);
`design.md` (data model, statuses, views); `stage-03-personal.md` (personal space, My tasks, All projects);
`stage-04-views.md` (view config, URL ↔ view); `stage-09-quick-actions.md` (Done check, Undo, bulk, swipe, long press,
cross-project board, quick-create project picker); `stage-10-move-projects.md` (moves between projects).

## User decisions this plan follows (2026-12-09)

1. **One page, `/tasks`.** A view decides which tasks show; project is a filter. Old URLs redirect: `/tasks/mine` → My
   tasks; `/tasks/personal` → project filter Personal; a project's page or link → All tasks filtered to that project;
   `?view=` links keep working.
2. **Built-in views in every workspace:** **My tasks** (opens by default): my personal tasks plus everything assigned to
   me, open only, List, grouped "Assigned to you" / "Personal". **All tasks**: everything I can open, open only. People
   still make their own views. Everyone can adjust the built-in views for themselves; only workspace admins change the
   workspace default.
3. **One kind of saved view:** a name, filters, a layout and a sort. Existing views are migrated without losing any (a
   project-scope view becomes a view with that project filter). Filters: project (any / Personal / No project / each
   project), assignee (Mine = assigned to me + personal, Anyone, Unassigned, a person), status (open / any / done),
   label, type, priority, due; sort.
4. **Layouts:** List, Board by status (statuses are global), Timeline, and the new **People board**: one column per
   person plus "Unassigned" first; moving a card to a column assigns it (drag on desktop; tap / long press → "Assign to"
   sheet on phones). Columns are the people who can open the filtered projects (all workspace members for All tasks,
   the project's members for one project). Each column header shows that person's open-task load. A task with several
   assignees shows in each of their columns; moving it swaps only the person it was moved away from. A personal task
   moved to someone else asks which project, then moves (Stage 10) and assigns in one step.
5. **Phone like a mobile issues app:** row 1 = view name (tap → views sheet) + layout switch + search; row 2 = one
   sideways-scrolling row of filter chips; changed filters show a dot and "Save as view". Two-line rows. Boards: one
   column per screen, snapping. Swipe right = Done, swipe **left = Assign** (changed from 09B's Delete); long press
   keeps the full menu including Delete. Desktop: a sidebar with views (with counts) and projects as one-click filter
   shortcuts; hover actions on rows (Done, Assign); pickers as dialogs.
6. **Task detail:** tapping a row or card opens the task, full screen on a phone (back arrow), as a right-side panel on
   desktop (the list stays visible). Status, assignees, project, due and labels as tappable chips, the full
   description, comments with a composer pinned at the bottom (Enter sends, `@` mentions as today), and a **Mark done**
   button in the header that stays visible while scrolling. `/tasks/[key]` keeps working for links.
7. **New task, description first:** the description box comes first; a title is suggested from the first sentence as
   you type (filler such as "we need to", "can you", "please" trimmed; cut at a word near 70 characters). "Write
   title" asks AI. Create with an empty title also asks AI and falls back to the first-sentence title if AI has not
   answered within about 3 s. A typed title always wins; AI never renames a task after creation. AI = the workspace's
   own key (Anthropic, OpenAI, Gemini), fastest model, counted against the budget; no key, budget used up or a failure
   → the first-sentence fallback, silently, with a short hint. The project defaults to the current project filter;
   Personal for the Personal filter and My tasks; otherwise No project (so people can be assigned).
8. **Personal and No project** in every project choice (filter, New task, move). Personal stays private. No project is
   team work that fits no project: everyone in the workspace can see, assign and comment. Built as an automatic,
   lazily created **workspace project** shown as "No project", open to every member, with its own key, hidden where a
   real project would appear, but filterable.
9. **From the prototype's "Agreed":** "Mine" = assigned to me plus my personal tasks; the page shows the current
   workspace's projects plus Personal (not every workspace, as My tasks does today); with one project filtered, a ⋯ menu
   offers that project's Tasks settings and epics; on phones `@` opens the people list above the keyboard.

10. **GitHub on the one page (added 2026-12-09):** it must be easy to see which repository and issue a task is linked
    to and to open the issue on GitHub. GitHub comments stay synced with task comments (Stage 07), and a comment can
    still be made private: only visible in Veerify, never sent to GitHub.

## Decisions (builder's call, recorded here)

### No project: one workspace project per workspace (confirmed, no new kind of task space)

- **`project.kind`** (new column, `text not null default 'standard'`, check `in ('standard','workspace')`), partial
  unique index on `organization_id` where `kind = 'workspace'`: at most one per workspace.
- The row: `name` `'No project'`, `slug` `'_workspace'` (user slugs match `^[a-z0-9-]+$`, so it can never collide or be
  requested through slug routes), `accessMode` `'workspace'`, `isPublic` false, `settings` `{ tasksEnabled: true }` and
  every other tool off, one default product (keeps the "a project has ≥ 1 product" invariant; nothing shows it).
- **Created lazily** by `ensureWorkspaceProject(organizationId, actor)` (`server/services/tasks/workspace-project.ts`):
  an advisory lock per workspace, then `insert … on conflict do nothing` + read back, in one transaction with its
  `task_project_settings` (key below) and counter. Called when someone picks No project in New task, in a move, or in
  the Assign flow, and by `POST /api/tasks/workspace-project`. Filtering by No project before it exists shows an empty
  list (no row is created by reading).
- **Key:** `TEAM`, else `deriveTaskKey(workspace name)`, else the usual `candidateKey` attempts, unique per workspace
  and never `ME`. Workspace admins can change it in its Tasks settings like any project key.
- **Why it needs no new kind of space** (each checked in the code at 09B + 10):
  - _Tasks, keys, counters, epics, labels, comments, mentions, followers, reminders, recurrence, activity:_ all keyed
    by `projectId`; `TaskSpace` stays `project | personal`.
  - _Permissions:_ `resolveProjectRole` gives every workspace member `member` (accessMode `workspace`) and workspace
    owners / admins `admin`; `requireTasksAccess` and the bulk resolver work by id, so No project needs no branch.
  - _Moves (Stage 10):_ `transferBetweenProjects` checks same workspace, Tasks on in both and access to the target —
    all true for No project. Moving out of No project follows the normal rule (creator or a project admin, i.e. a
    workspace admin). The move target list gains No project (it is hidden from `listAccessibleProjects`, so the move
    dialog's source of projects adds it explicitly).
  - _Realtime:_ `projectChannel(id)` and `authorizeChannel` use `hasProjectAccess` by id: works unchanged.
  - _GitHub:_ not connectable. `requireGithubConnectableProject` (new, in `repos.ts`) refuses `kind = 'workspace'`
    with 400 (`VALIDATION_ERROR`); repository pickers and issue routing never list it (they enumerate projects of the
    workspace, which now exclude it — see the audit task). A task in No project can be moved to a real project and
    linked there.
- **Hidden where a real project would appear:** `listAccessibleProjects`, `listAccessibleProjectsForUser`,
  `listAccessibleProjectIds`, `filterProjectAccess`'s callers that enumerate, `requireProjectBySlug`,
  `resolveActiveProjectForSession` (it can never be the active project), dashboard bootstrap / project switcher,
  project summaries, the public site (also never public), workspace project counts and limits, Marketing, Newsletter,
  Inbox, Status, Discord, imports, API-key context, and every `eq(project.organizationId, …)` enumeration (26 files at
  09B + 10, listed in 11A Task 3). These get `standardProjectsOnly` (`ne(project.kind, 'workspace')`). Lookups **by
  id** stay unchanged on purpose (that is how Tasks reaches it).
- **Shown** only in Tasks: the page's project filter and sidebar shortcuts, New task, Move, the Assign flow, the task
  page's project chip, `/tasks/settings?project=<id>` (key, Done retention, labels; no GitHub tab) and
  `/tasks/epics?project=<id>`.
- **"Tasks anywhere"** (whether the sidebar shows Tasks): No project counts only while it holds a live task
  (`workspaceProjectsWithTasks`), although its row has `tasksEnabled: true` so Tasks can open it. It is created only
  on first use, and an empty one never turns Tasks on by itself.

### One kind of view

- **`task_view` keeps its rows and ids** (so `?view=<id>` links keep working). The `scope` column, its check and the
  scope/project check are dropped; `projectId` stays and now means **"needs access to this project"**: set on write to
  the view's project filter when that is a real project (null for any / Personal / No project). Visibility rules stay:
  private views are the owner's; shared views are seen by members of the workspace who can open `projectId` when set.
  Edit rights stay: owner, or workspace owners / admins for shared views.
- **One config shape** (`lib/task-view-config.ts`, new; one field list instead of three scopes; `lib/task-views.ts`
  stays until 11B):

  | Key                               | Kind     | Values                                                                                       | Default (new view) |
  | --------------------------------- | -------- | -------------------------------------------------------------------------------------------- | ------------------ |
  | `layout`                          | layout   | `list`, `board`, `people`, `timeline`                                                        | `list`             |
  | `group`                           | grouping | `none`, `mine` (Assigned to you / Personal), `project`, `status`, `due`, `label`, `assignee` | `none`             |
  | `sort`                            | sort     | `updated`, `created`, `due`, `priority`, `key`                                               | `updated`          |
  | `project`                         | filter   | `''` (any), `personal`, `none` (No project), a project id                                    | `''`               |
  | `assignee`                        | filter   | `mine`, `''` (anyone), `none` (unassigned), a user id                                        | `''`               |
  | `status`                          | filter   | `open`, `''` (any), `done`, or one status (`backlog` … `review`, kept for migrated views)    | `open`             |
  | `labels`                          | filter   | `''`, `none`, label ids (any of; matched **by name** across projects, see below)             | `''`               |
  | `type`, `priority`, `due`, `epic` | filter   | as today (`epic` applies only with one project filtered)                                     | `''`               |
  | `scale`, `lanes`                  | timeline | as today; `lanes`: `project`, `assignee`, `epic` (epic only with one project)                | `week`, `project`  |

  `group`, `sort` and lanes that do not apply to the layout are kept but ignored (as `group` is today on the board).

- **Labels across projects:** the filter stores label ids (as 08A does) and the server matches tasks whose label's
  `lower(name)` equals the name of any selected id among labels the caller can see. One project filtered, that is the
  same as matching ids; across projects "bug" means every project's "bug". Renaming a label keeps the filter (the id
  stays); deleting it drops it on the next save (08A's rule). Personal tasks have no labels (08A).
- **Built-in views** are not rows of `task_view`. Their code defaults:
  - `my` — **My tasks**: `project ''`, `assignee mine`, `status open`, `layout list`, `group mine`, `sort updated`.
  - `all` — **All tasks**: `project ''`, `assignee ''`, `status open`, `layout list`, `group project`, `sort updated`.
  - **New table `task_view_builtin`**: `organization_id`, `builtin` (`my` | `all`), `user_id` (null = the workspace
    default), `config` (jsonb, canonical), `updated_at`; unique `(organization_id, builtin, user_id)` nulls not
    distinct. Effective config = the user's row, else the workspace row, else the code default.
  - Anyone saves their own adjustment ("Save" on a built-in writes their row) and can "Reset to workspace default"
    (deletes it). Workspace owners / admins also get "Save as workspace default" (writes the null-user row). See open
    question 1.
  - My tasks opens by default. Built-ins cannot be renamed, shared or deleted.
- **Migration of saved views** (custom SQL migration through `yarn db:generate --custom`, then the generated one that
  drops `scope`; a pure TS twin `migrateLegacyViewConfig(scope, projectId, config)` in `lib/task-view-config.ts` is
  unit-tested against the same table of cases, and an integration test runs the SQL on seeded legacy rows):

  | Old scope | `project`                        | `assignee`                             | `status`                    | Rest                                                                |
  | --------- | -------------------------------- | -------------------------------------- | --------------------------- | ------------------------------------------------------------------- |
  | `project` | its project                      | `me` → `mine`; `none`, ids, `''` as is | `''` (the board showed all) | layout, group, epic, labels, type, priority, due, scale, lanes kept |
  | `all`     | `''`                             | as stored (`me` → `mine`)              | `''`                        | layout, type, priority, due, scale, lanes; group `project`          |
  | `mine`    | as stored (`''`, `personal`, id) | `me` → `mine`; `anyone` → `''`; `none` | `''` or the stored status   | layout, group, type, due, scale, lanes                              |

  `projectId` is set from the project filter; positions are renumbered per workspace (mine views first, then All
  projects, then project views by project name, each in their old order). No view is dropped; the 50-views cap only
  blocks creating more. Old "All projects" views now also show personal tasks (open question 3).

- **URL ↔ view** keeps Stage 04's model (`base` = the view's effective config; URL keys override; `''` clears), so
  "changed filters" = `changedViewKeys(...)` non-empty → a dot on the changed chips and "Save as view" / "Save".

### One list endpoint

- **`GET /api/tasks/list`**: the active workspace's tasks the caller can open plus their personal tasks, with the view
  filters above as query keys, `q` (title or key contains, 2–100 characters), `sort`, `board=1` (Done tasks past each
  project's retention left out, as today), `limit` (1–500, default 200), `offset`. Answers `{ tasks, projects, people?,
hasMore }`:
  - `projects`: refs of projects in the workspace the caller can open with Tasks on, plus No project when it exists
    (`isWorkspace: true`, name "No project"), plus `{ id: 'personal' }`;
  - `people` (with `people=1`): who can open the filtered projects (one project: its members; No project or any: the
    workspace's members), each `{ id, name, image }`, for the People board and the assign pickers.
  - 403 for a `project` the caller cannot open; built on `listTasksAcross` (09B) with the new filters.
- **`GET /api/tasks/counts`**: open-task counts for the built-ins, up to 25 saved view ids (`views=a,b`), and each
  project shortcut (one grouped query). Counts use the view's filters with `status open` forced unless the view filters
  `done`. Sidebar only; refreshed with realtime, debounced.
- `/api/tasks/mine` and `/api/tasks/all` stay for API clients (documented as superseded); the UI stops using them.

### Assignment

- **Deltas on PATCH and bulk:** `addAssigneeIds` / `removeAssigneeIds` (not with `assigneeIds`), applied under the task
  space lock to the current set, so the People board's swap never undoes a concurrent change. Same checks as today (the
  person can open the project; personal tasks refuse assignees), one `assignees_changed` activity, the usual
  notifications and GitHub assignee push.
- **Move and assign in one step:** `POST …/transfer` gains `assigneeIds` (only for moves into a project, at most 10):
  set inside the move's transaction after the move, each checked against the target's access snapshot (the one Stage
  10's plan already reads). Used by "personal → someone" and by moving into No project from the Assign sheet. The move
  plan token (Stage 10) is unchanged; assignees are not part of the plan.
- **People board rules:** columns are Unassigned, then people sorted by name with the caller first. A drop on a person
  who cannot open the task's project is refused before the request ("Dana can't open Releet"). Unassigned only lists
  tasks with no assignee; dragging a multi-assignee task from A to Unassigned removes A only. Personal tasks show in
  their owner's column; moving one to another person or to Unassigned opens the project picker (No project first, then
  the projects that person can open), then transfers with `assigneeIds`. Column load = open tasks in that column under
  the view's other filters.

### Page and UI

- **`/tasks` query:** `view` (`my`, `all` or a saved view id; default `my`), the view keys above, `task=<key>` (detail
  open), `new=1` (quick-create), `q`.
- **Redirects** (`middleware/tasks-legacy.ts`, a route middleware on the tasks pages; pure mapping in
  `lib/tasks-legacy-url.ts`):
  - `/tasks/mine?…` → `/tasks?view=my` with old keys mapped (`assignee me` → dropped, `anyone` → `assignee=`, `project`,
    `status`, `group`, `layout`, `type`, `due`, `scale`, `lanes`); `view=<id>` kept;
  - `/tasks/personal?…` → `/tasks?view=all&project=personal` (+ `new=1` kept);
  - `/tasks` with a legacy project key (`epic`, `labels`, `type`, `priority`, `assignee=me`, `layout=board`, …) and no
    `view` / `project` → `view=all&project=<active project id>` when the dashboard scope is one project; plain `/tasks`
    → My tasks;
  - `/tasks/KEY?project=…` and notification links are unchanged; the task page's "Back" goes to `from`, else `/tasks`.
- **Sidebar navigation:** one **Tasks** item (workspace section, `requiresTasksAnywhere`) replaces the project-section
  Tasks item, its Settings sub-item, My tasks and Personal tasks. Command palette: "New personal task" opens
  `/tasks?new=1&project=personal`.
- **⋯ menu** with one project filtered: Tasks settings and Epics, linked as `/tasks/settings?project=<id>` and
  `/tasks/epics?project=<id>`; both pages take `project` (falling back to the active project), so No project works
  without becoming active.
- **Desktop:** left pane (views with counts, "+ New view", Projects: Personal, No project, each project with Tasks on
  and its open count); main pane header (view name, layout switch, search, New task), filter chips row, "Filters
  changed · Save as view · Reset"; rows with hover actions Done and Assign; the detail panel on the right (list
  narrows, stays usable).
- **Phone (≤ 640 px):** header row (view name ▾ → views sheet with views and project shortcuts; layout switch; search
  toggles a search field), then the chip row (horizontal scroll, no wrap); two-line rows (title; key · project · due ·
  comments · labels, avatars right); boards one column per screen with CSS scroll snap; the detail full screen.
- **Swipe left = Assign:** 09B's left swipe (Delete with Undo) becomes Assign: a short left swipe reveals "Assign", a
  full one opens the Assign sheet. Delete moves to the long-press sheet only (already there).
- **Board by status:** with `status open` the board still shows a Done column with tasks done within retention, so
  dragging to Done and "what just finished" keep working; `status done` shows only Done.
- **Task detail** (`TaskDetail.vue`, extracted from `pages/tasks/[key].vue`: data loading, realtime, field saves,
  comments, activity; `variant: 'page' | 'panel'`). The panel stacks chips (status, assignees, project, due, labels)
  above the description, then comments, with the composer pinned at the bottom and "Open full page" for links, GitHub,
  feedback, reminders and repeat. **Mark done** (or "Reopen") sits in the sticky header. The page keeps its two-column
  layout and gains the same Mark done button.

### Built (11B), changes from the plan above

- **Tasks in the sidebar** is one item under **You** (not the workspace section): it is a daily page, next to
  Notifications; the command palette keeps "New task" and "Tasks settings" (the active project's).
- **Look, per the user's review of the prototype (2026-12-09):** rows are the prototype's two-line rows on every width
  (GitHub-style status circle that is also the Done checkbox: dashed Backlog, ring Todo, half In progress, three
  quarters Review, filled check Done; `--task-*` tokens), one flat list with small group headers and a task count,
  chips read "Veerify", "Label: github", "Sort: Updated", the view title shows a dot when filters changed, a
  segmented layout switch, desktop Done / Assign on hover, a floating New task button on phones, compact board cards.
- **GitHub link:** desktop rows and every card show `repo#123`; on phones the row stays two lines and the issue is
  reached from the task's own ⋯ menu (11C detail).
- **Task pages never switch the active project** (`/api/tasks/projects/{id}/info`): the one page is workspace-wide and
  No project can never be active. Tasks settings and Epics take `?project=`.
- `/tasks/mine` and `/tasks/personal` redirect on the server too (they would otherwise match `/tasks/[key]`).

### GitHub on the page and in the detail (user decision 10)

- Nothing new on the server: the task DTO already carries `github` (`repoFullName`, `number`, `url`, `syncState`,
  `badges`) and comments carry `internal` and `githubAuthor` (Stage 07).
- **Rows and cards:** a linked task shows `owner/repo#123` (GitHub mark + `repo#123`, full name on hover) as a link
  that opens the issue in a new tab; it does not open the task. On phones it is part of the second line. A task whose
  issue is still being created shows "Creating issue…"; a broken link shows the existing broken badge. 07's sync
  badges (conflict, not syncing) stay.
- **Detail (panel and full screen):** the chip row has a GitHub chip `owner/repo#123` with "Open on GitHub" (new tab),
  plus the sync state when it is not syncing; the existing issue section (`TaskGithubIssue`) stays under "More" on
  the panel and on the full page.
- **Comments:** GitHub comments show the GitHub login and mark ("on GitHub"). The pinned composer of a linked task
  has a "Private" toggle ("Only visible in Veerify, not posted to GitHub"), off by default; private comments show a
  "Private" badge. It is the existing `internal` flag (wording changes from "Internal" to "Private" in the UI only;
  the API field stays `internal`). Tasks without an issue keep the toggle hidden (nothing leaves Veerify anyway).
  Making a synced comment private keeps 07's confirmation ("deletes it on GitHub").

### AI titles

- **`lib/task-title.ts`** (pure, shared by client and server): `titleFromDescription(text, max = 70)`: first sentence
  (up to `. ! ?` followed by space or end, or the first line), Markdown and mention markup stripped, leading filler
  removed repeatedly (case-insensitive: "we need to", "we should", "we have to", "need to", "can you", "could you",
  "would you", "please", "i think we should", "let's", "it would be nice to", "there is a need to"), first letter
  upper-cased, trailing punctuation dropped, cut at the last word boundary at or before `max` (hard cut when a single
  word exceeds it), `''` when nothing is left.
- **`POST /api/tasks/title-suggestion`** `{ projectId: id | 'personal', description }` → `{ title, source: 'ai' |
'fallback', reason?: 'no_key' | 'budget' | 'failed' | 'timeout' | 'empty' }`:
  - permission: can create tasks in the target (personal: always; project: `requireTasksAccess`), and the target is in
    the active workspace (personal uses the active workspace's key);
  - rate limited per user (20 per minute) and per workspace (300 per hour) with `server/utils/rate-limit.ts`; over the
    limit → fallback with reason `failed` (the UI never blocks on it);
  - LLM: `callOrgLlm` gains an optional `signal` and `providers` (Anthropic, OpenAI, Gemini only; Perplexity is a
    search model), the provider's `extract` model (the cheapest and fastest: Claude Haiku, GPT Luna, Gemini Flash
    Lite), schema `{ title: string }`, description cut to 4000 characters, a 2.5 s server timeout; usage and budget
    exactly as other one-off calls (`reserveCallBudget` / `settleCallBudget`, `recordUsage`, `tasks:title` metric);
  - answer cleaned (one line, quotes stripped, ≤ 80 characters); empty or invalid → fallback;
  - never logs the description or the answer.
- **Quick-create:** description box first; title field below with the live suggestion as its value until the user
  types in it (then the suggestion stops); hint text under it: "Title from your first sentence" / "Title written by AI"
  / "AI isn't set up for this workspace, so the title is your first sentence" (short, no error styling). "Write title"
  calls the endpoint and fills the field. Create with an empty title: calls the endpoint with a 3 s client timeout,
  then the fallback, then creates. A task is never renamed after it is created. The project picker defaults to the
  page's project filter, else No project (Personal for the Personal filter and My tasks; 09's picker, with No project added after Personal).

## Global Constraints

- `createError()` with `createErrorResponse(code, msg)`; `createSuccessResponse(data)`; new error codes only where a
  client branches on them (none needed so far).
- Every route has an `@openapi` block (tag `[Tasks]`), then `yarn openapi:generate`; `yarn openapi:check` passes; every
  route works with personal API keys (`requireAuth` / `requireAuthWithOrganization` and the task access utilities).
- Schema only through `yarn db:generate` (data migration through `yarn db:generate --custom`); no drift.
- Every task write under the task space lock (`lockTaskSpaces` / `lockLiveTask`), with activity entries and
  `tasks.changed` after commit, as the existing services do.
- No project is never public, never listed among a workspace's projects outside Tasks, never connectable to GitHub,
  never the active project.
- Options API only, `<Skeleton>` while loading, error states with retry, `components/ui` untouched, `Badge` variants for
  status colours, pickers as `Dialog` on desktop and `Sheet` on phones.
- Public repository: no private names, hosts or data in commits, docs or test fixtures.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **No saved view is lost or widened** by the migration: every row survives with its id, owner, visibility and
   project access; a project view stays invisible to people who cannot open the project → 11B Task 0.
2. **No project never leaks into project lists** (switcher, public site, Marketing, Newsletter, Inbox, Status, GitHub,
   limits) and can never become the active project, while Tasks reaches it by id → 11A Task 3.
3. **The list endpoint shows exactly what the caller may open:** restricted projects, other people's personal tasks,
   other workspaces, Tasks-off projects, labels by name never reveal a project's tasks → 11A Task 4.
4. **Assignee deltas and move-and-assign are atomic and race-safe** (concurrent swaps, a person losing access mid-move,
   a stale board) → 11A Tasks 5–6, 11C Task 1.
5. **Built-in view rights:** members change only their own row; only workspace admins change the workspace default →
   11A Task 2.
6. **AI title:** permission, rate limit, budget reservation released on timeout, no description in logs, a typed title
   always wins → 11D.

---

# Part 11A — Server (`agent/TASKS-11A-views-server`)

### Task 1: The one view config

**Files:** `lib/task-view-config.ts` (new, pure: the field list of the table above, `defaultViewState()`,
`viewStateFromConfig`, `viewConfigFromState`, `parseViewConfig`, `applyViewQuery`, `changedViewKeys`, `viewQuery`
without a scope; `BUILTIN_VIEWS` with the code defaults; `migrateLegacyViewConfig(scope, projectId, config)`), tests
`tests/task-view-config.test.ts`. `lib/task-views.ts` (the three scopes) stays as it is until 11B removes it.

- [ ] Tests: the migration case table through `migrateLegacyViewConfig`; canonical config (same state, same config and
      URL); `epic` ignored without one project; unknown values fall back to defaults; built-in defaults.
- [ ] Implement; commit `feat(tasks): one view config for the Tasks page`.

### Task 2: Built-in views

**Files:** `server/database/schema/tasks.ts` (`taskViewBuiltin`), migration, `server/services/tasks/builtin-views.ts`
(`listBuiltinViews(userId, orgId)`, `saveBuiltinView(userId, orgId, key, config, target: 'me' | 'workspace')`,
`resetBuiltinView(userId, orgId, key, target)`), routes `server/api/tasks/views/builtin/[key].put.ts` (`{ config, target }`),
`[key].delete.ts` (`?target=me|workspace`), tests `tests/integration/task-views-builtin.test.ts`.

- [ ] Tests: effective config precedence (user → workspace → code); a member saves and resets their own; a member's
      `target: workspace` → 403; a workspace admin writes the workspace default and others see it unless they have
      their own; built-ins cannot be renamed or deleted; config canonicalised; a personal API key acts as its owner.
- [ ] Implement; commit `feat(tasks): built-in My tasks and All tasks views with personal and workspace defaults`.

### Task 3: No project (workspace project) and the audit

**Files:** `server/database/schema/feedback.ts` (`project.kind`, partial unique index), migration,
`server/services/tasks/workspace-project.ts` (`ensureWorkspaceProject`, `getWorkspaceProject`, `isWorkspaceProject`),
`server/api/tasks/workspace-project.get.ts` / `.post.ts` (active workspace; GET may answer `null`), `server/utils/project-access.ts`
(`standardProjectsOnly`), the audit: `server/utils/{project-access,project-context,project-categories,project-summary,
dashboard-bootstrap,organization-access,user-api-keys,mail-limits,mail-forward-count,marketing-access,product-rules}.ts`,
`server/api/projects/[slug].put.ts`, `server/api/public/o/[orgSlug]/index.get.ts`, `server/services/public-site/context.ts`,
`server/services/github/{repos,sync-inbound,task-state}.ts`, `server/services/marketing/**` and
`server/services/newsletter/**` enumerations, `server/services/tasks/{settings,transfer}.ts` (move targets add No
project), `lib/sidebar-nav.ts` rule input (`tasksAnywhere`), tests `tests/integration/task-workspace-project.test.ts`.

- [ ] Tests: two concurrent `ensureWorkspaceProject` calls create one row; key `TEAM` or the next free one; every
      workspace member can open, create, assign, comment; a restricted-project member who is in the workspace can too;
      someone outside the workspace cannot (404); it is absent from `GET /api/projects`, the dashboard bootstrap, the
      project switcher data, the public org page, `listAccessibleProjectIds`, Marketing / Newsletter / Inbox project
      pickers, GitHub repository connection (400) and routing targets; `setActiveProject` with
      its id → 404; a Stage 10 move into and out of it works; realtime subscription to its channel is authorized for
      members; it does not turn Tasks on in the sidebar until it holds a task.
- [ ] Implement; commit `feat(tasks): No project, a hidden workspace project for team tasks`.

### Task 4: The page's list endpoint and counts

**Files:** `server/services/tasks/tasks.ts` (`listTasksAcross` gains `assignee: 'mine'`, `status: 'open' | 'done'`,
`labelsByName`, `q`, `sort`; `peopleForFilter`), `server/utils/task-input.ts` (`taskListQuerySchema`, shared with the
view field list), `server/api/tasks/list.get.ts`, `server/api/tasks/counts.get.ts`, tests
`tests/integration/task-list.test.ts`, `tests/tasks-lib.test.ts` (query helpers).

- [ ] Tests: `assignee mine` = assigned to me in any project of the workspace plus my personal tasks; another person's
      personal tasks never show; a restricted project shows only with access; another workspace never; Tasks off →
      left out; `project none` = No project's tasks; `project` the caller cannot open → 403; labels by name across two
      projects, ids of a project the caller cannot open ignored; `status open` / `done` / one status; `board=1`
      retention; `q` on title and key; each `sort`; paging; `people=1` for one project, No project and any; counts
      equal the list totals for the built-ins and a saved view.
- [ ] Implement; `yarn openapi:generate`; commit `feat(tasks): one task list for the Tasks page, with counts`.

### Task 5: Assignee deltas

**Files:** `server/utils/task-input.ts` (`addAssigneeIds` / `removeAssigneeIds` on the update and bulk patch, exclusive
with `assigneeIds`), `server/services/tasks/tasks.ts` (`applyAssigneeDelta` under the lock), `bulk.ts`, tests
`tests/integration/tasks.test.ts`, `tests/integration/task-bulk.test.ts`.

- [ ] Tests: add + remove in one request; two concurrent swaps on the same task both land; adding someone without
      access → 400 and nothing changes; personal task → 400; one `assignees_changed` entry; notifications only to the
      added person; a linked GitHub issue gets one assignee push.
- [ ] Implement; commit `feat(tasks): add and remove assignees without sending the whole set`.

### Task 6: Move and assign in one step

**Files:** `server/utils/task-input.ts` (transfer body `assigneeIds`), `server/services/tasks/transfer.ts`
(`transferToProject` / `transferBetweenProjects` assign inside the transaction, checked against the access snapshot),
`server/api/tasks/projects/[projectId]/[taskRef]/transfer.post.ts` (OpenAPI), tests
`tests/integration/task-transfer.test.ts`.

- [ ] Tests: personal → No project with an assignee lands assigned with one move and one assignee activity; an assignee
      who cannot open the target → 400 and the task stays personal; `assigneeIds` with `to: personal` → 400; the
      assigned person is notified once, after commit.
- [ ] Implement; commit `feat(tasks): move a task and assign it in one step`.

### Task 7: Docs and gates

- [ ] `.agents/CLAUDE.md` (Tasks: one page, No project, endpoints in the table), `docs/mcp.md` recipes (list, views,
      No project), `stage-11-one-page.md` status. Gates: `yarn typecheck`, `yarn lint`, `yarn format:check`,
      `yarn openapi:check`, `yarn harness:docs`, drizzle no drift, unit + tasks integration tests.

# Part 11B — The page (`agent/TASKS-11B-one-page`)

### Task 0: Migrate saved views to the one kind

**Files:** `lib/task-views.ts` (removed; everything uses 11A's `lib/task-view-config.ts`), `server/database/schema/tasks.ts` (`taskView`
without `scope`; index `(organization_id, position)`), custom migration `yarn db:generate --custom` (config rewrite and
renumbering in SQL), generated migration (drop `scope` and its checks), `server/services/tasks/views.ts` (no tab sets;
`projectId` from the filter on write; `storedConfig` drops unknown labels across the workspace), routes
`server/api/tasks/views/*` (no `scope`; `GET` lists the workspace's built-ins and views), tests
`tests/integration/task-views.test.ts`, `tests/integration/task-views-migration.test.ts`.

- [ ] Tests: the case table above through the SQL on seeded rows of every
      old scope (ids, owners, visibility, positions kept; `projectId` set for project views); a shared project view is
      still hidden from someone who cannot open the project; a new view with a project filter gets `projectId`, without
      one gets null; `?view=<old id>` loads the migrated view; canonical config (same state, same config and URL);
      `epic` ignored without one project; unknown values fall back to defaults.
- [ ] Implement; `yarn db:generate --custom` then `yarn db:generate`; `yarn openapi:generate`; commit
      `feat(tasks): one kind of saved view, migrated from the three scopes`.

### Task 1: Page shell, views and filters

**Files:** `pages/tasks/index.vue` (rewritten: one page, view + URL state through `lib/task-views.ts`, data through
`/api/tasks/list`, realtime on every project in view and the user channel), `lib/tasks-page-mixin.ts` (trimmed to the
one page), `components/tasks/TaskViewsNav.vue` (desktop sidebar: views with counts, projects), `TaskViewsSheet.vue`
(phone), `TaskFilterChips.vue` (one chip per filter, each a `Popover` + `Command` on desktop and a `Sheet` on phones;
dot when changed), `TaskViewSaveDialog.vue` (save / save as / workspace default / reset), `TaskSearchField.vue`,
`components/tasks/TaskViewTabs.vue` (removed), `pages/tasks/mine.vue` and `personal.vue` (removed; redirects below),
tests `tests/e2e/tasks-one-page.spec.ts`.

- [ ] Playwright (desktop and phone 390 px with touch): opening Tasks shows My tasks grouped "Assigned to you" /
      "Personal"; All tasks shows other people's tasks and personal ones of mine; a project shortcut filters; changing
      a filter shows the dot and "Save as view"; saving a view, reload, it is in the sidebar / sheet with its count;
      a member adjusts My tasks and resets it; an admin saves the workspace default and a member sees it; search;
      the phone chip row scrolls sideways and the page never scrolls horizontally.
- [ ] Implement; commit `feat(tasks): one Tasks page with views and filter chips`.

### Task 2: Layouts over one list

**Files:** `components/tasks/TaskGroupedList.vue` (groups `mine`, `assignee`), `TaskCrossBoard.vue` (board by status for
any filter, Done column rule), `TaskTimeline.vue` (lanes), `TaskRow.vue` (two-line phone row, hover actions Done /
Assign on desktop), `TaskCard.vue`, phone boards with scroll snap; tests in `tasks-one-page.spec.ts`.

- [ ] Playwright: list, board (drag to Done on desktop; one column per screen with snapping on phone), timeline; the
      layout switch is saved with the view; a linked task's row and card show `repo#123` linking to the issue (fake
      GitHub App, as `tasks-github*.spec.ts`).
- [ ] Implement; commit `feat(tasks): list, board and timeline layouts on the one page`.

### Task 3: Old URLs, navigation and swipe left

**Files:** `lib/tasks-legacy-url.ts`, `middleware/tasks-legacy.ts`, `pages/tasks/[key].vue` (back link), `pages/tasks/
settings.vue` and `pages/tasks/epics/*.vue` (`?project=`), `lib/sidebar-nav.ts`, `lib/command-actions.ts`,
`lib/route-guard.ts`, `components/tasks/TaskRow.vue` (left swipe = Assign; until 11C, the Assign action opens 09's
assignee picker), unit `tests/tasks-legacy-url.test.ts`, e2e in `tasks-one-page.spec.ts` and the existing
`tasks-personal`, `tasks-views`, `tasks-mobile` specs updated.

- [ ] Tests: each legacy URL maps (unit table) and redirects (e2e: `/tasks/mine`, `/tasks/personal?new=1`, a project's
      `/tasks?epic=…`, an old `?view=` id); the sidebar has one Tasks item; the ⋯ menu opens the project's Tasks
      settings and epics, also for No project; swipe left reveals Assign.
- [ ] Implement; commit `feat(tasks): old Tasks URLs redirect to views; one Tasks item in the sidebar`.

# Part 11C — People board and task detail (`agent/TASKS-11C-people-detail`)

### Task 1: People board and the Assign sheet

**Files:** `components/tasks/TaskPeopleBoard.vue` (columns from `people`, loads in headers, drag with the board's
existing drag code; multi-assignee cards in each column; drop → assignee delta), `TaskAssignSheet.vue` (Sheet on
phones, Dialog on desktop: people who can open the task's project, Unassigned; for personal tasks → project step),
`TaskMoveAssignDialog.vue` (personal → someone: No project first, then the projects that person can open; Stage 10's
preview of what a move drops when it drops anything), `lib/task-people-board.ts` (pure: columns, card placement, the
delta a drop means, refusals), tests `tests/task-people-board.test.ts`, `tests/e2e/tasks-people-board.spec.ts`.

- [ ] Tests (unit): placement of unassigned / one / two assignees / personal; drop A → B = remove A add B, A → B when B
      already assigned = remove A, Unassigned → B = add B, A → Unassigned = remove A, drop on someone without access
      = refused, personal → anyone = move flow. Playwright: desktop drag assigns and the header loads change; phone
      long press → Assign to → person; a two-assignee task moved from A to C keeps B; a personal task dragged to a
      colleague asks for the project and lands in No project assigned to them.
- [ ] Implement; commit `feat(tasks): People board, assign by moving cards`.

### Task 2: Task detail panel and full-screen view

**Files:** `components/tasks/TaskDetail.vue` (extracted from `pages/tasks/[key].vue`), `TaskDetailChips.vue`,
`TaskCommentComposer.vue` (pinned; Enter sends, Shift+Enter new line, `@` list above the keyboard),
`pages/tasks/[key].vue` (thin wrapper, Mark done), `pages/tasks/index.vue` (`task=` query → panel / full screen,
history back closes), tests `tests/e2e/tasks-detail.spec.ts`.

- [ ] Playwright: desktop row click opens the panel and the list stays clickable; Mark done marks it and the row leaves
      the open-only view with Undo; changing status, assignee, due and labels from the chips; a comment with Enter; an
      `@` mention notifies; phone: full screen, the header with Mark done stays while scrolling a long description, the
      composer stays at the bottom, back returns to the same scroll position; `/tasks/KEY` still works; a linked
      task's detail shows its `repo#123` chip opening the issue, a GitHub comment shows the GitHub login, and a
      comment posted with "Private" never reaches the fake GitHub while a normal one does.
- [ ] Implement; commit `feat(tasks): open a task beside the list or full screen, with Mark done`.

# Part 11D — New task, description first, AI titles (`agent/TASKS-11D-ai-titles`)

### Task 1: First-sentence title

**Files:** `lib/task-title.ts`, tests `tests/task-title.test.ts`.

- [ ] Tests: filler trimmed (also stacked: "Please can you …"), only at the start; first sentence vs first line;
      abbreviations such as "e.g." do not end a sentence; 70-character cut at a word; one very long word; Markdown,
      links and `@` mention markup stripped; empty → `''`; non-Latin text.
- [ ] Implement; commit `feat(tasks): title from the first sentence of a description`.

### Task 2: Title suggestion endpoint

**Files:** `server/services/marketing/llm-call.ts` (`signal`, `providers` options), `server/services/tasks/title-suggestion.ts`,
`server/api/tasks/title-suggestion.post.ts`, tests `tests/integration/task-title-suggestion.test.ts` (mocked
provider `fetch`).

- [ ] Tests: AI answer cleaned and returned with `source: ai`; no key → fallback `no_key` and no provider call; budget
      reached → `budget`; provider error, invalid answer or 2.5 s timeout → fallback and the reservation released;
      usage recorded on success; Perplexity-only workspace → `no_key`; no access to the project → 403; rate limit →
      fallback; the description never appears in logs.
- [ ] Implement; `yarn openapi:generate`; commit `feat(tasks): AI task titles on the workspace's own key`.

### Task 3: Description-first quick-create

**Files:** `components/tasks/TaskQuickCreateDialog.vue` (description first, live suggestion, "Write title", Create with
an empty title, hints; project default = filter else No project (Personal for Personal / My tasks); No project in the picker), `lib/task-create-target.ts`,
tests `tests/e2e/tasks-new-task.spec.ts`.

- [ ] Playwright (no AI key in e2e, so the fallback path; the AI path is covered by the integration test and one e2e
      with a stubbed endpoint): typing a description fills the title; typing a title stops the suggestion; Create with
      an empty title creates the first-sentence title; the project defaults to the filter, else No project (Personal for Personal / My tasks); No project
      works; phone layout.
- [ ] Implement; commit `feat(tasks): write the description first, the title follows`.
- [ ] Gates for the stack: typecheck, lint (0 errors), format, `openapi:check`, `harness:docs`, drizzle no drift, unit,
      integration, and `tests/e2e/tasks*.spec.ts` on a production build, phone and desktop projects.

## Open questions (recommendations; 1–7 decided by the user on 2026-12-09)

1. **What does "only admins change the workspace default" cover?** **Decided (user, 2026-12-09): yes, as recommended.** Admins edit the workspace-wide config of
   the two built-in views (what My tasks and All tasks show for people who have not adjusted them). Which view opens
   first stays My tasks for everyone in Stage 11; a per-workspace "opens first" choice can come later.
2. **Label filter across projects by name?** **Decided (user, 2026-12-09): yes.** The alternative, ids only, makes a label filter
   useless outside one project.
3. **Old "All projects" views now include my personal tasks** (All tasks = everything I can open). **Decided (user, 2026-12-09): yes, as recommended.** Recommended: accept
   it; the alternative is a sixth project filter value "Any project, not personal" just for migrated views. A user who
   wants the old result sets the assignee or project filter.
4. **No project's key:** recommended `TEAM` (else derived from the workspace name), editable by workspace admins. **Decided (user, 2026-12-09): yes, as recommended.**
5. **Does AI need a consent switch?** **Decided (user, 2026-12-09): no new switch, as recommended.** Recommended: no new switch. AI runs only on the user's own action (Write title, or
   Create with the title left empty), on the workspace's own key and budget, and the hint says AI wrote it. Workspace
   admins who want no AI calls remove the key (as for Marketing). If the user wants an explicit switch, add a
   workspace-level "AI task titles" toggle in Workspace settings → AI keys.
6. **My tasks across workspaces.** **Decided (user, 2026-12-09): yes, as recommended.** Today's My tasks spans every workspace; the one page shows the current workspace plus
   Personal (agreed). Recommended: keep `/api/tasks/mine` for API clients; nothing in the UI spans workspaces any more. Exception (user, 2026-12-09): a personal task's Move dialog keeps listing the projects of every workspace.
7. **Moving a personal task to Unassigned on the People board** (team work, nobody yet): **Decided (user, 2026-12-09): yes, as recommended.** recommended the same project
   step as moving it to a person, then it lands unassigned.
8. **11B/11C split:** the brief suggested 11A server / 11B UI / 11C AI titles; the UI is estimated at ~4500 lines, so it
   is 11B (page, views, layouts, redirects) + 11C (People board, detail), and AI titles become 11D.
