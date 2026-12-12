# Stage 12D — Sort new tasks in rounds Implementation Plan

> **For agentic workers:** steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New tasks of a project (open, created in the last 14 days, no priority or nobody assigned) are sorted in a
few quick rounds on the board: **Priority** (keys 1–5), **Start** (Now N, Next X, Later L, Won't do W) and **Who**
(people's initials, U = up for grabs). Cards move by drag, by key, or by tapping a card and then a column (phones).
**Suggest** places every card of the round with a one-line reason (the workspace's AI key, rules when there is none).
Nothing is saved until the review list is applied, as one `POST /api/tasks/bulk`. Agents do the same with the MCP tool
`sort_tasks`. Covers VEER-61, issue #259.

**Architecture:** one PR (`agent/TASKS-12D-sort-rounds`), no schema change.

- **Pure logic** in `lib/task-sort-rounds.ts`: the rounds and their columns, the Who keys from people's names, which
  cards each round shows, placing and undoing, the rule suggestions, the changes list and the bulk items it becomes.
  Used by the component, the suggestion service and the MCP tool, so they agree.
- **Server:**
  - `server/services/tasks/sort-rounds.ts`: `listSortCandidates(project, now)` (the new tasks, newest first, at most
    100, plus the total) and `suggestSortRound(...)` (AI with rules fallback).
  - `GET /api/tasks/projects/[projectId]/sort` — `{ total, tasks, people }` (`?count=1`: `{ total }` only, for the
    banner and the header button). Tasks access (project member, Tasks on).
  - `POST /api/tasks/sort-suggestions` — `{ projectId, round, tasks: [{ id, priority?, start? }] }` →
    `{ suggestions: [{ taskId, column, reason }], source: 'ai' | 'rules' }`. Tasks access to the project; 20 per minute
    per user; workspace AI key through `callOrgLlm` (like `title-suggestion`), 12 s deadline, rules for anything the
    model leaves out or gets wrong. Descriptions are sent to the provider, never logged or stored.
  - Apply goes through the existing `POST /api/tasks/bulk` (no new write path).
- **UI:**
  - `components/tasks/TaskSortRounds.vue`: the whole sort view as one component (full-screen overlay, own data
    loading). Props `projectId`, `projectName`, `taskIds` (optional subset), `closeLabel`, `applyChanges` (default
    true). Events `close`, `applied` (`{ changes, succeeded, failed, results }`) and `finish` (`{ changes, items }`,
    always emitted on Review → Apply; with `applyChanges: false` the host applies and logs). The Meeting (12H) opens it
    with `closeLabel="Back to meeting"` and reads `applied` (or `finish`).
  - `pages/tasks/index.vue`: when the filter names one project (No project included, not Personal), it reads
    `?count=1` and shows a **Sort** button with the count in the header and a banner above the Board layout
    ("N new tasks have no priority or owner yet. Sort them in rounds"). The count re-reads with the sidebar counts
    (realtime). After Apply the list refreshes.
- **MCP:** `server/mcp/tools/tasks.ts` with `sort_tasks` (personal keys). Reads the candidates, takes the agent's
  decisions per task (priority, start, assignee), optionally fills the rest with Suggest round by round, returns the
  changes list; with `apply: true` it sends the same bulk update and returns the results. Documented in `docs/mcp.md`.

## Rounds (from the mock)

| Round    | Columns (key)                                        | Cards                                |
| -------- | ---------------------------------------------------- | ------------------------------------ |
| Priority | Urgent 1, High 2, Medium 3, Low 4, None 5            | every task                           |
| Start    | Now N, Next X, Later L, Won't do W                   | not Won't do; by chosen priority     |
| Who      | one per assignable person (initials), Up for grabs U | not Won't do, not Later; by priority |

- Who keys: first letter of the first name, else of the last name, else the next letters of the name, else a digit;
  `U` and `Z` are reserved (Up for grabs, Undo). People are the project's members (`listProjectMembers`, same list as
  the assignee picker), sorted by name; more than ~30 is fine (columns scroll), keys run out after letters and digits
  and the rest are drag / tap only.
- Keyboard: the column key places the selected card; ↑ / ↓ pick a card (unsorted first, all when none are left);
  `Z` undoes the last drop (it also goes back to that round); `Enter` goes to the next round (or the review when it is
  the last) once no card is left; `Escape` closes. Keys are ignored while typing in a field and with ⌘ / Ctrl / Alt.
- Drag: pointer events (`pointerdown` on a card, 6 px threshold, a ghost follows the pointer, the column under it is
  highlighted, `pointerup` drops). Tap: tapping a card selects it, tapping a column places the selected card.
- Round chips show `sorted/total` and switch rounds. Cards left unsorted in a round are simply not changed for that
  field: **Next round** is always available (primary once every card is placed).
- A card shows its current value when it has one (e.g. assigned to Alex), and the decisions of earlier rounds as chips.

## Decisions → changes

| Decision         | Patch (only when it differs from the task now)                               |
| ---------------- | ---------------------------------------------------------------------------- |
| Priority X       | `priority: X`                                                                |
| Start Now / Next | `status: 'todo'` when the task is in Backlog; tasks already further stay put |
| Start Later      | `status: 'backlog'` when the task is in To do; In progress / Review stay put |
| Start Won't do   | `status: 'done'`                                                             |
| Who person       | `assigneeIds: [person]`                                                      |
| Who Up for grabs | `assigneeIds: []`                                                            |

Bulk items are ordered Now before Next before the rest, so in the To do column (where a status change lands at the
end) Now tasks sit above Next tasks. The review list is one line per task with its changes in words, Apply sends one
`POST /api/tasks/bulk` (≤ 100 items, one project, so `assigneeIds` is allowed), and the result toast says how many
were applied and how many failed (failed ones stay listed with their error and can be retried).

## Suggest rules (no AI key, or the AI misses a card)

- Priority: a bug, or a title/description that mentions a crash, outage, data loss, security or "broken" → High
  ("Users run into it"; security/data loss → Urgent); due within 7 days → High ("Due soon"); due within 30 days →
  Medium ("Due this month"); a story → Medium ("New feature someone asked for"); else Low ("No deadline or user impact
  found").
- Start: Urgent / High → Now, Medium → Next, Low / None → Later (reason: the priority), no priority decided → Next.
- Who: the person most often assigned to tasks of the same epic in this project (last 180 days, "Works on <epic>"),
  else of the same type ("Did similar bugs" / stories / tasks), else Up for grabs ("Nobody stands out").

## Files

- Create `lib/task-sort-rounds.ts`, `tests/task-sort-rounds.test.ts`.
- Create `server/services/tasks/sort-rounds.ts`, `tests/task-sort-suggestions.test.ts` (AI parsing + fallback with a
  fake `call`).
- Create `server/api/tasks/projects/[projectId]/sort.get.ts`, `server/api/tasks/sort-suggestions.post.ts`;
  `taskSortSuggestionsSchema` in `server/utils/task-input.ts`; regenerate OpenAPI (`server/generated/openapi-routes.ts`).
- Create `tests/integration/task-sort-rounds.test.ts` (candidates: window, filters, access; suggestions fallback).
- Create `server/mcp/tools/tasks.ts` (`sort_tasks`), register it in `server/mcp/server.ts`, test in
  `tests/mcp-sort-tasks.test.ts` with a fake `callApi`; update the tool-list test.
- Create `components/tasks/TaskSortRounds.vue`; edit `pages/tasks/index.vue` (button, banner, overlay).
- Create `tests/e2e/tasks-sort-rounds.spec.ts` (desktop: keys, undo, review, apply; phone 390: tap card then column).
- Docs: `docs/mcp.md` (sort_tasks), `.agents/CLAUDE.md` (short note under Tasks page).

## Steps

- [ ] Plan (this file), claim, draft PR.
- [ ] `lib/task-sort-rounds.ts` + unit tests.
- [ ] Service, routes, OpenAPI, integration tests.
- [ ] MCP `sort_tasks` + tests + docs.
- [ ] `TaskSortRounds.vue`, page button and banner.
- [ ] Playwright desktop + phone.
- [ ] Gates (`harness:verify`, typecheck, lint, format, test, openapi:check), review, ready.

## Decisions made without the user

1. **Won't do closes the task as Done.** There is no cancelled status, and deleting is too strong for a planning
   call. The review list says "close as won't do". (A repeating task closed this way starts its next occurrence, as
   Mark done does.)
2. **Next is To do below Now**, not a separate state: Now items are applied first, so they land above Next in To do.
   Tasks already In progress or Review are not moved back by Now / Next / Later.
3. **Who replaces the assignees** with the chosen person (as the mock); Up for grabs clears them. A task already
   assigned shows its current person on the card; leaving it unsorted keeps it.
4. **Unsorted cards are allowed.** A round can be left with cards in the tray; those fields stay as they are.
5. **At most 100 tasks per sort** (the bulk limit, so Apply is one request). The newest 100 are taken; the banner
   shows the full count.
6. **The Where round is left out** until areas exist (12G adds it as an optional round through the same round table).
7. **No per-workspace switch yet.** The README allows hiding Sort per workspace while it is tried; the button only
   shows when there is something to sort, which is quiet enough. 12H adds the switch with Meeting (#273).
8. **Suggest works per round** (so Start can follow the priorities just chosen) and sends the earlier rounds'
   decisions along. Each call is one model request for all cards of the round.
9. **A sorted task is not new any more.** "No priority or nobody assigned" alone would bring an Up for grabs task
   back for 14 days, so a task also counts as new only while nobody has changed its status, priority or assignees
   (`task_activity`): no new column, and tasks triaged by hand drop out too.
10. **Escape closes without asking**, as the mock does; nothing was saved, and the board shows the same banner again.
11. **Suggest keeps what a task has.** A priority set already and a person already assigned are suggested as they
    are ("Already set", "Already assigned") and not sent to the model, so Accept never downgrades or unassigns.
12. **A sort that reviewed a task marks it as sorted, even when nothing changed** (changed after review, #273).
    None, no move or Up for grabs on an unassigned task is a decision too, so it should not come back in every sort.
    Apply sends such tasks (placed in at least one round, no change: `sortReviewedIds`) to
    `POST …/sort/reviewed`, which records a `sort_reviewed` activity entry ("sorted the task and kept it as it was");
    the candidate query treats it like a status / priority / assignee change. No new column. Cards left unsorted in
    every round stay new. With only such tasks the button says "Mark as sorted". `sort_tasks` does the same on apply
    (`markedSorted`).
13. **`sort_tasks` never applies fresh suggestions.** It returns the full `decisions` behind a proposal; applying
    means sending those back with `apply: true`, and `suggest` with `apply` is refused, so what is written is what
    the user saw.
