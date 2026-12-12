# Stage 12E — Two entries, My focus, Plan my day, Suggested for you Implementation Plan

**Goal:** the menu gets two ways into the one `/tasks` page. **Tasks** in the project tool group opens the active
project's tasks (its views, its open epics, board by default); **My tasks** under You opens your work in every project
plus Personal on **My focus**: quick capture, a summary line, Plan my day, and groups Today / Now / Ready to start /
Waiting / Blocked / Suggested for you / Backlog / Done this week. A task opens in the same panel (`?task=KEY`) from
either place.

**Issue:** #260. **Program plan:** `README.md` in this folder (decisions 1 and 2, outline 12E). **Spec:** the agreed
mock (`renderNav()` both entries, `focusView()`, `suggestions()`, `sugRow()`, `planDayCands()`, `planDayHtml()`, the
`entry` / `pswitch` / `addtoday` / `take` / `notnow` / `planday` actions, the capture submit handler, the crumb).

**Base:** stacked on Stage 12A UI (#275, `agent/TASKS-12A-dependencies-ui`, itself on #269). Uses 12A's
`readiness`, `needs`, `unlocks`, `waiting` on task DTOs and `dependencyInfoOfTasks`. Stage 12G (areas, map) runs in
parallel on the same base and edits the same page: the views-column sections and the focus view are new components,
and `pages/tasks/index.vue` only gains small, additive hooks.

**Architecture:** two stacked PRs (the stage came to ~3450 changed lines with tests, over the ~3000-line aim):

- **12E-1 — Server** (`agent/TASKS-12E-my-tasks-server`, stacked on #275): schema + migration, day picks,
  suggestions, task preferences, the My focus built-in and `focus` grouping, `completedFrom` / `projectsMine`, routes +
  OpenAPI, MCP `get_my_focus` / `plan_my_day`, docs.
- **12E-2 — UI** (`agent/TASKS-12E-my-tasks`, stacked on 12E-1): the two menu entries (sidebar, phone tabs, More,
  ⌘K, nav preference migration), the project entry and its views column, My focus, Plan my day, Suggested for you,
  Playwright.

---

## Data model (one migration)

### `task_day_pick` (new, `server/database/schema/tasks.ts`)

| Column       | Type                                   | Notes                                    |
| ------------ | -------------------------------------- | ---------------------------------------- |
| `user_id`    | text, FK → `user.id` on delete cascade |                                          |
| `task_id`    | text, FK → `task.id` on delete cascade |                                          |
| `day`        | date                                   | the person's calendar day (`YYYY-MM-DD`) |
| `position`   | integer                                | order picked                             |
| `created_at` | timestamp                              |                                          |

Primary key `(user_id, day, task_id)`; index on `task_id` (cascade). Picks belong to one day: nothing is carried over;
the next day simply has no rows. Rows older than 14 days are deleted by the person's next write (no job needed).

### `task_suggestion_dismissal` (new)

| Column       | Type                                   | Notes                                  |
| ------------ | -------------------------------------- | -------------------------------------- |
| `user_id`    | text, FK → `user.id` on delete cascade |                                        |
| `task_id`    | text, FK → `task.id` on delete cascade |                                        |
| `reason_key` | text (≤ 100)                           | the suggestion's reason when dismissed |
| `created_at` | timestamp                              |                                        |

Primary key `(user_id, task_id)`: one row per task; Not now again with another reason replaces the key. A suggestion
is hidden only while its current reason key equals the stored one, so it comes back when the reason changes.

### `task_view_builtin`

Check gains `'focus'` (the My focus built-in view can be adjusted per person / workspace like the others).

### `user.settings.tasks.projectLayout` (no migration)

The last layout used in a project's Tasks, per user (`list` | `board` | `people` | `timeline`), merged in SQL like
`user.settings.navigation`.

---

## Rules

### Entry (pure, `lib/task-entry.ts`)

- `taskEntryOf(query)`: **project** when the URL has a `project` that names one project (an id or `none`; not
  `personal`) and no `view`; otherwise **mine**. `project=active` (the menu's literal link before the active project
  is known) is resolved by the page to the active project id (`router.replace`).
- Project entry's base state (`projectEntryState(id, layout)`): defaults + `project=<id>`, `group=none`, layout = the
  remembered project layout or `board`. Presets in its views column: **All tasks** (the base), **Assigned to me**
  (`assignee=mine`), each open epic (`epic=<id>`). A preset is not an unsaved change (no "Save as view" row); anything
  else is, and saving it makes a normal saved view.
- Changing the layout in project entry stores it (`PUT /api/tasks/preferences`) and the base follows, so the URL stays
  `/tasks?project=<id>`.
- The project switcher changes project entry (the page follows `veerify:active-project-changed` when the shown project
  was the active one), never My tasks.
- My tasks entry: built-in views **My focus** (`focus`, default for plain `/tasks`), **Waiting**, **All tasks**, then
  saved views; the old **My tasks** built-in (`my`) keeps working by link (`?view=my`) but is not listed (its name is
  now the entry's). Projects in the column are links to that project's Tasks (`/tasks?project=<id>`), with the count of
  your open tasks there.

### My focus (`grouping: 'focus'`, pure grouping in `lib/task-focus.ts`)

The view's config: `assignee=mine`, `status=open`, `layout=list`, `group=focus`. Groups (empty ones hidden, except Now):

| Group          | Tasks                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------- |
| Today          | today's picks (any status, in pick order), "n of m done"; only when there are picks       |
| Now            | In progress and Review                                                                    |
| Ready to start | `readiness = ready`; by due date (none last), then by open tasks it unlocks               |
| Waiting        | status Waiting (row shows the back-on date)                                               |
| Blocked        | `readiness = blocked`                                                                     |
| Suggested      | from `GET /api/tasks/suggestions` (own rows: why + Today / Take it / Not now)             |
| Backlog        | Backlog that is not blocked                                                               |
| Done this week | Done, completed in the last 7 days (separate read: `status=done&completedFrom=<today-6>`) |

A picked task shows only in Today. Summary line: in progress, ready, waiting, blocked, due this week (open, due within
7 days, overdue included), **Plan my day**. Other groupings and layouts work as before on top of the same view (the
Group chip keeps offering every grouping; Focus is added).

### Quick capture (`lib/task-capture.ts`)

`parseCapture(text, today)`: finds one date word (`today`, `tonight`, `tomorrow`, a weekday name, optionally after
`on` / `by` / `due`), removes it, and returns `{ title, dueDate }`. A weekday means the next such day (today's weekday
means a week from today). The first letter is capitalised. The task is created as a personal task (`ME-n`), status To
do, with that due date, through the existing create route; the toast says where it went.

### Plan my day

Dialog with candidates in sections (each task once): **In progress**, **Due this week**, **Suggested**, **Ready** (top
6 by unlocks). Opens with today's picks ticked, else the first 3 candidates. Footer: "n picked" ("2–3 is a good day";
more than 3: "more than 3 rarely fits in a day"). **Set today** replaces the day's picks (`PUT /api/tasks/day`).

### Suggested for you (computed on read; `server/services/tasks/suggestions.ts`)

For the active workspace's projects the caller can open with Tasks on plus their personal tasks; tasks picked today and
dismissed with the same reason are left out; each task once, in this order, at most 6:

1. **waited_on** — open tasks assigned to you (or your personal tasks) that an open task assigned to someone else
   needs: "Alex is waiting on this · unlocks KEY-2, KEY-5". Key: the sorted ids of those tasks.
2. **back** — your Waiting tasks whose back-on date is within 7 days: "Back from Waiting Dec 14: reason". Key: date.
3. **due** — yours, due within 5 days (or overdue), To do or Backlog and not blocked: "Due Dec 15 and not started" /
   "Overdue since Dec 9 and not started". Key: date.
4. **grab** (at most 3) — ready, unassigned project tasks in projects you work in: "Nobody on it · ready · Acme ·
   unlocks 2". Projects you work in = projects where you have an open assigned task or finished one in the last 30
   days (`suggestionProjectsFor`; Stage 12G swaps in areas). Key: `grab`.

Reason keys are `kind:<short hash of the details>`. Actions: **Today** (adds a pick), **Take it** for grab (assign to
me with `expectAssigned: none`, then add a pick; 409 says someone took it), **Not now**
(`POST /api/tasks/suggestions/dismiss`).

### Menu

- `lib/sidebar-nav.ts`: project group gains **Tasks** after Inbox (`/tasks?project=active`, `module: tasksEnabled`,
  `hideInAllProjects`). The visibility context carries `activeProjectId`; `navHref(item, ctx)` turns `project=active`
  into the id for links (sidebar, More sheet, tab bar, ⌘K). The You group's **Tasks** becomes **My tasks** (`/tasks`,
  still `requiresTasksAnywhere`). The preference key stays the item URL.
- `lib/nav-preferences.ts`: stored preferences without `tasksSplit` that hide `/tasks` also hide the new project entry
  (the old item meant both); every save stores `tasksSplit: true` (and the migrated `hidden` when the save does not
  send it), so the migration runs once.
- Phone tab bar: the project entry may be a tab (`tabbableNavItems` allows entries marked `tab: true`); the tab bar,
  More sheet and picker link with `navHref`; the active tab for `/tasks` follows the entry (`activeTabUrl` with query).
- ⌘K: both entries in Go to ("Tasks" titled "Project tasks", "My tasks").

---

## Server API (OpenAPI on each, personal keys work)

| Route                                      | What                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `GET /api/tasks/day?day=`                  | today's picks as task DTOs the caller can still open (active workspace + personal)       |
| `PUT /api/tasks/day`                       | `{ day, taskIds }` (≤ 20) replaces the day's picks                                       |
| `POST /api/tasks/day/picks`                | `{ day, taskId }` adds one (Today, Take it); idempotent                                  |
| `GET /api/tasks/suggestions?today=`        | `{ suggestions: [{ task, kind, reason, reasonKey, action: today \| take }] }`, at most 6 |
| `POST /api/tasks/suggestions/dismiss`      | `{ taskId, reasonKey }` Not now                                                          |
| `GET/PUT /api/tasks/preferences`           | `{ projectLayout }`                                                                      |
| `GET /api/tasks/list` (+ `completedFrom`)  | Done tasks completed on or after a date (Done this week)                                 |
| `GET /api/tasks/counts` (+ `projectsMine`) | your open tasks per project (My tasks' project links, project entry's Assigned to me)    |

`day` must be within one day of the server's UTC date (a person's local day). A pick needs a live task the caller can
open now in the active workspace (or their own personal task). Service: `server/services/tasks/day-picks.ts`.
`listTasksAcross` gains `ids` and `completedFrom` filters (additive).

**MCP (decision):** personal-key tools `get_my_focus` (today's picks + suggestions, compact) and `plan_my_day`
(`PUT /api/tasks/day` by keys) in `server/mcp/tools/tasks.ts`. The OAuth connection gets a read-only `get_my_focus`
(#285): picks and suggestions limited to the grant's projects with Tasks on, personal ones only with Personal shared
and only picks made in a workspace of a granted project; dependency keys outside the grant are never named.

---

## UI

- `components/tasks/TaskProjectNav.vue` (new): project entry's views column — heading (project name, "Tasks in this
  project"), Views (All tasks, Assigned to me, saved views filtered to this project, New view), Epics (open epics with
  open counts), `#meeting` and `#library` slots (Stage 12H / 12F; sections render only when filled), "Your tasks in
  every project →".
- `TaskViewsNav.vue`: My tasks heading, builtins My focus / Waiting / All tasks, projects as links (`→`) with your
  open count, a hidden-`my` rule.
- `components/tasks/TaskFocusView.vue` (new): capture form, summary + Plan my day, groups (through `TaskGroupedList`
  sections) and `TaskSuggestionList.vue` (new). `TaskPlanDayDialog.vue` (new).
- `pages/tasks/index.vue`: entry computed, header crumb ("Acme ›" / "My tasks ›") and `useHead` title, project-entry
  base, layout memory, `project=active`, switcher following, focus data loads (picks, done this week, suggestions)
  only while the focus grouping shows, refresh on realtime.
- `lib/task-views-mixin.ts`: `DEFAULT_VIEW_KEY = 'focus'`; project entry as a pseudo view key `project` (never sent to
  the views API).

## Tests

- Unit: `task-entry`, `task-capture` (dates, weekday wrap, prepositions), `task-focus` (grouping, order, summary),
  `nav-preferences` migration, `sidebar-nav` (project Tasks visibility, href), `mobile-shell` active tab with query,
  suggestion rules (pure part: ordering, cap, reason keys) in `tests/task-suggestions.test.ts`.
- Integration (`tests/integration/task-focus.test.ts`): picks (scope, replace, add, other day empty, deleted task
  hidden, another workspace's task refused), suggestions (each kind, dismissal hides until the reason changes, picks
  excluded, cap 6, no access → not suggested), preferences, `completedFrom`, `projectsMine`.
- Playwright (`tests/e2e/tasks-focus.spec.ts`, desktop 1280 and phone 390): menu entries, project entry board + views
  column + "Your tasks in every project", capture with "tomorrow", Plan my day → Today group "n of m done", Take it /
  Not now on a suggestion.

## Decisions made without the user

- Old built-in **My tasks** (`my`) stays as a view reachable by link but is not listed; My focus is a new built-in
  (`focus`) rather than a changed `my`, so people's adjustments of `my` are not reinterpreted.
- The menu's project entry links `/tasks?project=active` as its stable key (hidden / tab preferences stay one key per
  entry); links are rewritten to the active project's id when it is known, and the page resolves `active` itself.
- Remembered project layout is one value per user (not per project), stored server-side in `user.settings`.
- Picks are limited to the active workspace and personal tasks; at most 20 per day; rows older than 14 days are pruned
  on the next write.
- "Projects you work in" (grab suggestions) = open assignment or a task finished in the last 30 days, until areas.
- MCP: personal-key tools only (see above).
- The project's **Tasks** is the last item of the project group (Overview … Status, Tasks): in the app Inbox is its own
  group, so "after Inbox" in the mock maps to the end of the project tools.
- Picking a project in My tasks' column opens that project's Tasks (`/tasks?project=<id>`, a push, so Back returns);
  Personal stays a filter of All tasks.
- The project entry's title is the preset (Tasks, Assigned to me, the epic's name) with the project name as the crumb;
  My tasks shows "My tasks ›" and the view name.
- The project switcher moves an open project entry to the newly active project (`router.replace`); My tasks stays.
- Fix round (after the screenshot review): picks carry the workspace (`task_day_pick.organization_id`, part of the
  key), so a personal task picked in one workspace is part of that workspace's day only and Set today in another
  never replaces it. The stage's unmerged migration was regenerated instead of adding a second one.
- Fix round: Suggested for you never offers Waiting, blocked or done tasks (`isSuggestable`, applied to every
  source). The **back** kind ("Back from Waiting") is gone: a Waiting task comes back by itself on its date and already
  shows in the Waiting group.
- Fix round: a picked task still shows only in Today (as in the mock), and the summary still counts every open task
  of yours. Now says where started tasks went instead of "Nothing in progress": hint "In progress · n more on Today",
  empty text "The n tasks in progress are on Today." ("Pick one from Ready" only while Ready has tasks).
- Fix round: My focus shows each task once. A suggestion whose task already shows in a group (Today, Now, Ready,
  Waiting, Blocked, Backlog, Done) is left out of Suggested for you there (`focusSuggestions`); Plan my day keeps
  them (its sections already show each task once).
- Fix round: layout and the timeline's scale and lanes are display choices, not filters: they no longer show
  "Filters changed / Save as view" (`unsavedViewKeys`). A view still saves them through the views column's dialog.
- Fix round: the desktop sidebar marks the entry of the current page (longest matching path; the two Tasks entries
  told apart by the query, like the phone tab bar).
- Fix round: suggestions are read again after every list change (own writes and realtime), at most every 10 s, with
  a trailing read at the end of the window instead of dropping the change (was: at most once a minute, no retry).
- Stack refresh: the Tasks header title and its crumb keep their full text. The title group no longer shrinks to an
  8rem basis (12A's header); when it and the toolbar do not fit on one line, the toolbar moves under it. The title
  truncates only when it alone is wider than the row, the crumb first, with the full "crumb › title" as its tooltip.
- Stack refresh: a project's own Tasks pages (`/tasks/settings`, `/tasks/epics…`, `/tasks/github…`, `/tasks/meetings`)
  light the project's Tasks entry in the sidebar and tab bar; a task's own page (`/tasks/ACME-12`) stays on My tasks.
