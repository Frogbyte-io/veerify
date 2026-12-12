# Task planning — Plan Index (Stage 12)

**Goal:** Make Tasks the place where a small hardware and software team plans a product, not just a list. Two ways into
the one `/tasks` page (the project's Tasks and your own My tasks), dependencies and a computed Ready / Blocked state, a
Waiting status, checklists, a task library, sorting new tasks in rounds, a weekly meeting mode, areas and a Map layout,
agent prompts with Start in T3, and AI planning suggestions that agents can also produce over MCP.

**Created:** December 12, 2026. Follows Stage 11 (`docs/plans/2026-12-06-tasks-module/stage-11-one-page.md`).

**Spec:** the clickable mock agreed with the user on 2026-12-11 ("Tasks blueprint", version 4, kept outside the repository because
it shows workspace data) and the decisions below. Veerify tasks: VEER-57 (agent prompt), VEER-59 (templates →
library), VEER-60 (dependencies), VEER-61 (sorting in rounds).

---

## User decisions (2026-12-11)

1. **One page, two entries.** Stage 11's single `/tasks` page stays; project stays a filter. The menu gets two entries
   that open it with different defaults:
   - **Tasks** in the project tool group (after Inbox), shown when Tasks is on for the active project and following the
     project switcher. Opens `/tasks?project=<id>` on the board (remembers the last project layout). The views column
     shows that project's views (All tasks, Assigned to me), its open epics as filters, its meeting and the library.
     Project tools (Map, Sort, Meeting, Plan with AI) live here.
   - **My tasks** under You (replaces the "Tasks" item there). Your work in every project plus Personal, opening on
     **My focus**. Projects in its views column are links that switch to that project's Tasks. All tasks stays as a view.
   - A task opens in the same panel with the same `?task=KEY` link from either place. The project switcher changes Tasks,
     never My tasks.
2. **My focus** is the default view of My tasks: quick capture on top, then Today (when planned), Now (in progress),
   Ready to start (sorted by due date, then what it unlocks), Waiting, Blocked, **Suggested for you**, Backlog, Done
   this week. Summary line: in progress, ready, waiting, blocked, due this week, **Plan my day** button.
   - **Plan my day:** pick 2–3 tasks for today from In progress / Due this week / Suggested / Ready. They show in a
     Today group on top with "n of m done"; unfinished picks are not carried over automatically (they drop back into
     their normal group the next day).
   - **Suggested for you** (computed on read, never stored): tasks of yours someone else is waiting on (an open task
     assigned to another person needs it), tasks coming back from Waiting within 7 days, yours due within 5 days and not
     started, ready unowned tasks in your areas (once areas exist). Each row says why and has Today (or **Take it** for
     unowned) and **Not now** (hidden until the reason changes; stored per user).
3. **Dependencies** (VEER-60): "Needs" / "Unlocks" between tasks of the same workspace. **Ready** and **Blocked** are
   computed, never set: an open, not-started task is Blocked while any task it needs is open, else Ready. Rows and cards
   show "Ready · unlocks N" and "Needs KEY +n". Completing a task says what it made ready. No cycles.
4. **Waiting** is a status (board column) with a reason and a back-on date; the task comes back to To do by itself on
   that date (notify the assignees). A Waiting view lists them.
5. **Checklists** in the task panel (above Description); n/m on rows and cards. Library tasks bring theirs.
6. **Task library** (VEER-59): per workspace, blueprints of common tasks (title, description, checklist, links, type,
   priority, area) grouped into kits (e.g. "Board revision": BOM, production files, upload to product folder, EMC test…).
   **New task ▾ From library** opens a picker: tick tasks, choose the epic/project, fill variables (`{product}`, `{rev}`,
   `{folder}`), add all with their order as dependencies. **Save to library** in the task ⋯ menu.
7. **Sort in rounds** (VEER-61): on the board, new tasks without priority or owner get a Sort button and banner.
   Round 1 Priority (keys 1–5), round 2 Start (Now N / Next X / Later L / Won't do W), round 3 Who (initials; U = up for
   grabs), optional Where (area). Drag, press a key, or tap card then column (phones). Undo per drop (Z). **Suggest**
   places every card with a one-line reason (workspace AI key; rules when none). Nothing is saved until the review list
   is applied, as one bulk update. One tool used alone and from the meeting.
8. **Meeting mode:** started from the project (header button, meeting card). Steps: wins (done since last meeting), stuck
   (blocked / waiting / overdue), ready with nobody on it (who takes it), new this week (card by card, or "Sort all on a
   board instead"), missing tasks (library), recap. Decisions are saved as you go; the recap is posted to the project's
   Discord channel and as a comment on each epic touched. A meeting is stored with its decisions.
9. **Areas, nested epics and Map:** a project has areas (Hardware, Firmware, Software, Mechanical, Ops… editable); an
   epic has an area and an optional parent epic; tasks inherit the area from their epic (overridable). Area is a filter
   chip, a Group by option, a task panel field and lanes on the Map. **Map** is the fifth layout: a project shows epics in
   area lanes; an epic shows its tasks connected by dependency arrows, with a "Not connected yet" tray.
10. **Agent prompt and Start in T3** (VEER-57): every task panel has an Agent section with the prompt (same format as the
    handoff payload, plus epic, area, checklist, needs/unlocks and links), Copy and Edit. **Start in T3** shows only when
    the workspace has an agent webhook and the task is a project task that can be worked by an agent (software or
    firmware area once areas exist, and Ready once dependencies exist); otherwise the section says why. Personal tasks
    never hand off.
11. **Plan with AI + MCP planning tools:** a side panel from the Map bar lists suggestions for a project (dependencies,
    area fixes, duplicates, risks, missing tasks from the library), each with a reason, ticked by default; Show draws
    them as dashed arrows; Apply writes the ticked ones. Agents feed the same list over MCP: `get_project_plan`,
    `propose_plan_changes` (lands in the review panel), `set_task_dependencies` (with `dry_run`), `sort_tasks`,
    `list_ready_tasks`; every task response carries `needs`, `unlocks`, `ready`, `area`, `checklist`.

## How this program ships

- **Base branch: `main`.** One PR per stage below. A stage that depends on another is cut from that stage's branch and
  stacked on it (PR base = that branch) until it merges; then rebase onto `main` and retarget (`gh pr edit --base main`).
  Stacked PRs get no CI (`ci.yml` runs only for PRs into `main`): run the checks locally.
- **Branch names:** `agent/TASKS-12<letter>-<slug>`. Each stage has a GitHub issue; claim it first (`.agents/CLAUDE.md`
  rule 17).
- **Detailed plans are written per stage when it starts**, against the code as it is then, as
  `stage-12<letter>-<slug>.md` in this folder (same format as the Stage 11 plan), and committed with the stage.
- **Gates:** `yarn harness:verify`; unit tests for pure logic and services, integration tests for routes; Playwright
  for UI (desktop 1280 px and phone 390 px). OpenAPI for new routes; MCP tools documented in `docs/mcp.md`. Migrations
  follow rule 18. Every PR is reviewed (sol-loop) before it is marked ready.
- **Feature flags:** none, except Sort and Meeting can be hidden per workspace while they are tried on one project.

## Stage map

| Stage | Title                                                                                               | Depends on | Status  |
| ----- | --------------------------------------------------------------------------------------------------- | ---------- | ------- |
| 12A   | Dependencies (Needs / Unlocks, Ready / Blocked, unlocks N) and the Waiting status with back-on date | —          | Planned |
| 12B   | Checklists                                                                                          | —          | Planned |
| 12C   | Agent prompt with Copy / Edit; Start in T3 only when a webhook is set and the task qualifies        | —          | Planned |
| 12D   | Sort in rounds on the board, with Suggest                                                           | —          | Planned |
| 12E   | Two entries (project Tasks, My tasks), My focus, quick capture, Plan my day, Suggested for you      | 12A        | Planned |
| 12F   | Task library: blueprints, kits, variables, From library, Save to library                            | 12B        | Planned |
| 12G   | Areas, nested epics, Map layout                                                                     | 12A        | Planned |
| 12H   | Meeting mode with agenda, decisions, recap                                                          | 12D        | Planned |
| 12I   | Plan with AI panel and the MCP planning tools                                                       | 12G        | Planned |

12A–12D are independent and start together from `main`. 12C and 12E pick up areas / Ready when 12A and 12G land
(12C ships the rule with whatever exists on its base and a TODO-free fallback: no area → any project task qualifies;
no dependencies → not blocked).

## Stage outlines

### 12A — Dependencies and Waiting

- `task_dependency (task_id, needs_task_id, created_by_user_id, created_at)`, unique pair, both tasks in the same
  workspace (personal tasks only with the owner's own tasks), no self-link, cycle check under the task locks. Deleting
  or moving a task keeps or drops links per Stage 10 rules (document it).
- Status `waiting` added to the check constraint and every status list (`lib/tasks.ts`, boards, filters, view config,
  OpenAPI enums, GitHub mapping: waiting maps to open). `waiting_reason text`, `waiting_until date`. A job brings tasks
  back to `todo` on the date and notifies assignees.
- Task DTO: `needs[]`, `unlocks[]` (key, title, status), `readiness: 'ready' | 'blocked' | null` (null for in progress,
  review, waiting, done). List endpoint returns them without N+1 queries. Filter `readiness`.
- UI: Needs / Unlocks in the task panel under the fields (add by key or search, remove), chips on rows and cards,
  completion toast "now ready: KEY". Waiting: status menu asks for reason and date; Waiting chip; Waiting built-in view.
- API + MCP: `GET/POST/DELETE` dependency routes, `needs` / `unlocks` / `ready` on `get_task`, `set_task_dependencies`
  with `dry_run`, `list_ready_tasks`.

### 12B — Checklists

- `task_checklist_item (id, task_id, position, text, done, done_by_user_id, done_at)`. CRUD + reorder routes; activity
  entries; checklist on the task DTO (`checklist: { done, total }` on list rows, items on detail).
- UI: Checklist section above Description (add, tick, edit, reorder, delete); `n/m` chip on rows and cards.
- GitHub: not synced (internal), stated in the panel. MCP: checklist on `get_task`, `update_task` accepts items.

### 12C — Agent prompt and Start in T3

- Shared `buildAgentPrompt(task)` (server + client) used by the handoff payload: current prompt plus epic, checklist,
  needs/unlocks and links when they exist. `GET …/agent-prompt` returns it.
- Panel section "Agent": prompt preview, Copy, Edit (edits apply to that copy / handoff only). **Start in T3** only when
  the workspace has an active agent webhook and the task qualifies; otherwise one line says why (no webhook → link to
  Workspace settings → Integrations; personal task; blocked). "Handed to agent" chip after a handoff. "Copy agent
  prompt" in the ⋯ menu.

### 12D — Sort in rounds

- Pure round logic in `lib/task-sort-rounds.ts` (rounds, keys, decisions, changes list). Sort session client-side only.
- Board banner + header Sort button with the count of new tasks (no priority or no owner, created in the last 14 days,
  open). Sort view: columns per round, tray of cards, drag / keys / tap-then-column, Undo, Suggest, review list, Apply
  via `POST /api/tasks/bulk`. Suggest: `POST /api/tasks/sort-suggestions` on the workspace AI key with a rules fallback.
- MCP `sort_tasks` (proposes or applies the same changes).

### 12E — Two entries and My focus

- Sidebar: Tasks in the project group (requires Tasks on for the active project; URL `/tasks?project=<id>`), My tasks
  under You. Phone tab bar and ⌘K updated. Nav preferences keep working (migrate the hidden "Tasks" key).
- `/tasks` reads the entry from the URL: with a project filter and no view → project setup (views column with project
  views, epics, meeting, library; board by default, last project layout remembered per user); otherwise My tasks setup.
- My focus built-in view (`grouping: 'focus'`), quick capture (dates like "tuesday"), Today
  (`task_day_pick (user_id, task_id, day)`), Plan my day dialog, Suggested for you (`GET /api/tasks/suggestions`,
  `task_suggestion_dismissal (user_id, task_id, reason_key)`), Take it / Today / Not now.

### 12F — Task library

- `task_blueprint`, `task_kit`, `task_kit_item` per workspace; `task.blueprint_id`. Seed a starter hardware kit only on
  request (no auto seed). Variables `{product}` `{rev}` `{folder}`.
- New task ▾ From library dialog (kits, tick tasks, target epic, variables, already-have detection by blueprint), Save to
  library from ⋯, Library entry in the project views column, management page under Tasks settings.

### 12G — Areas, nested epics, Map

- `task_area` per project (name, color, position, default set on first use), `epic.area_id`, `epic.parent_epic_id`
  (one level of nesting is enough for the UI; no cycles), `task.area_id` override.
- Area chip, Group by area, panel field; epic page shows parent / children. Map layout: project map (epics in area lanes,
  progress bars, suggested order from dependencies) and epic map (tasks by dependency depth, arrows, "Not connected
  yet" tray, drag one task onto another to add a dependency).

### 12H — Meeting mode

- `task_meeting (id, project_id, started_by, started_at, ended_at, decisions jsonb)`; per-project meeting settings
  (name, weekday, time). Meeting overlay with the steps in decision 8, card decisions write immediately, "Sort all on a
  board instead" opens 12D's sort view and logs its result, recap posted to Discord (`queueDiscordEvent`, new event
  `meeting_recap`) and as comments on epics.

### 12I — Plan with AI and MCP planning tools

- `task_plan_proposal (id, project_id, source 'ai' | 'agent', created_by, created_at, changes jsonb, status)`.
  Generator on the workspace AI key reads the project (tasks, epics, areas, dependencies, library) and proposes typed
  changes with reasons. Map bar **Plan with AI** panel: list, tick, Show (dashed arrows), Apply (writes through the
  12A / 12G services), Dismiss.
- MCP: `get_project_plan` (whole project in one call), `propose_plan_changes` (stored as a proposal for review),
  `set_task_dependencies` and `list_ready_tasks` (12A), `sort_tasks` (12D). `docs/mcp.md` gets a planning recipe.
