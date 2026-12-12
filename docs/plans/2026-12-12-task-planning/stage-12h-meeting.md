# Stage 12H — Meeting mode Implementation Plan

> **For agentic workers:** steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project's weekly meeting, run from `/tasks`. A **Meeting** button in the header (one project filtered) and
a **meeting card** in the views column (name, next time, items to go through, Start) open a full-screen meeting with
six steps: **Done since last meeting** (wins), **Stuck** (overdue, in progress for long; waiting and blocked once
Stage 12A lands), **Ready, nobody on it** (who takes it), **New this week** (card by card: priority, start, who; or
"Sort all N on a board instead", which opens Stage 12D's sort view), **Missing tasks** (New task; the library once
Stage 12F lands) and **Recap**. Each decision is written to the task at once and logged on the meeting, with Undo per
card. Finishing posts the recap to the project's Discord (`meeting_recap`) and keeps it on a meeting history page.
Timer and progress (cards decided / total) in the top bar; one step per screen on phones. API with OpenAPI (personal
keys work); MCP tools `get_meeting_agenda` and `record_meeting_decisions`. Issue #263.

**Base:** stacked on Stage 12D (PR #268, `agent/TASKS-12D-sort-rounds`); retarget to `main` after it merges.

**Architecture:** two stacked PRs if the whole exceeds ~3000 lines: **server** (`agent/TASKS-12H-meeting`: schema,
services, routes, Discord, MCP, docs, tests) and **UI** (`agent/TASKS-12H-meeting-ui`: overlay, card, button,
settings tab, history page, Playwright).

## Schema (`server/database/schema/task-meetings.ts`, exported from `schema/index.ts`)

- `task_meeting_settings (project_id pk → project, name, weekday int 0–6 (0 = Sunday), time text 'HH:MM',
time_zone text, updated_by_user_id, created_at, updated_at)`. One row per project, written by project admins. No row:
  defaults (name "<Project> weekly", Monday 09:00, UTC) and the card says "No weekly meeting yet".
- `task_meeting (id, project_id → project cascade, organization_id, name, started_by_user_id → user set null,
started_at, ended_at, since, agenda jsonb, decisions jsonb default [])`. Unique partial index on `project_id` where
  `ended_at is null`: one open meeting per project; starting again resumes it. `since` is where "this week" starts
  (the previous meeting's end, else 7 days back, at most 31 days back). `agenda` freezes the step lists at start
  (`{ wins: [taskId], stuck: [{ taskId, reasons }], unowned: [taskId], new: [taskId] }`) so a decided card does not
  drop out of its step and the order stays put.

## Pure logic (`lib/task-meeting.ts`, unit tested)

- `MEETING_STEPS` (`wins`, `stuck`, `unowned`, `new`, `missing`, `recap`) with names and questions.
- Decision shape: `{ id, step, kind: 'note' | 'change' | 'sort' | 'create', text, who, items: [{ taskId, key, title,
before, after, updatedAt, undone? }], byUserId, at, undoneAt }`. `before` / `after` hold only the changed fields
  (`status`, `priority`, `dueDate`, `assigneeIds`).
- `MEETING_NOTES` (`on_track` "still on track", `not_now` "not now", `keep` "stays in backlog"): decisions that change
  nothing but are logged and in the recap.
- `describeMeetingChange(key, before, after, names)` → the line ("ACME-12: priority High, To do, Alex takes it").
- `meetingProgress(meeting)` → `{ decided, total }`: cards of Stuck, Ready-nobody and New with a live decision.
- `meetingRecap(meeting, names)` → per person (the one who took a task, else "Team") the lines of live decisions, plus
  wins, decisions and minutes.
- `nextMeetingAt(settings, now)` → the next weekday/time in the settings' time zone (a meeting started within the last
  two hours still counts as "now").
- New-card decisions reuse Stage 12D's `sortChanges` (priority / start / who → patch), so a card and the sort board
  write the same thing.

## Server

- `server/services/tasks/meeting-agenda.ts`: `buildMeetingAgenda(project, since, now, timeZone)`:
  - **wins**: done, `completed_at >= since`, newest first, at most 50.
  - **stuck**: open tasks that are overdue (due before today in the meeting's time zone) or In progress / Review whose
    last status change is 7+ days old (`task_activity`), at most 30, overdue first. Reasons come from
    `STUCK_PROVIDERS`, a list of functions `(projectId, ctx) → Map<taskId, StuckReason[]>`: today `overdueAndSlow`;
    12A adds a provider for `waiting` (with reason and back-on date) and `blocked` (needs open tasks) without touching
    the rest.
  - **unowned**: To do, nobody assigned, not stuck, at most 30 by board position. `READY_FILTERS` (empty today) lets
    12A keep only Ready tasks.
  - **new**: created since `since`, open, not in the steps above, newest first, at most 100 (the bulk and sort limit).
- `server/services/tasks/meetings.ts`: settings read/write, `meetingSummary` (settings, next time, last meeting, open
  meeting, step counts), `startMeeting` (resume the open one; one older than 12 hours is closed quietly first),
  `getMeeting` (row + task DTOs of the agenda + people), `recordMeetingDecision`, `undoMeetingDecision`, `endMeeting`,
  `listMeetings`.
  - Writes go through `runTaskBulk` (the bulk service: per-task authorization, activity, notifications, realtime), each
    item with `expectUpdatedAt` from the read that produced `before`, so `before` is exactly what was replaced (409 for
    a task that changed in between: the client reloads it). The decision is appended with one atomic
    `decisions = decisions || $1` update.
  - Undo writes `before` back with `expectUpdatedAt` = the decision's `updatedAt` per item: a task changed since is not
    reverted and is reported. A created task is deleted (bulk delete, restorable for 24 hours as usual). Notes just
    get `undoneAt`.
  - End: sets `ended_at` once (idempotent) and, only for the call that ended it, `queueDiscordEvent(projectId,
{ type: 'meeting_recap', … })` after the update.
- Routes (Tasks access: any project member with Tasks on; settings PUT: project admins):

| Route                                                                 | Purpose                                     |
| --------------------------------------------------------------------- | ------------------------------------------- |
| `GET /api/tasks/projects/[projectId]/meeting` (`?agenda=1`)           | Summary; with `agenda=1` the live agenda    |
| `PUT /api/tasks/projects/[projectId]/meeting`                         | Meeting settings (admins)                   |
| `GET /api/tasks/projects/[projectId]/meetings`                        | History (newest first, `?before=` cursor)   |
| `POST /api/tasks/projects/[projectId]/meetings`                       | Start (or resume) the meeting               |
| `GET /api/tasks/projects/[projectId]/meetings/[meetingId]`            | The meeting with its agenda tasks and recap |
| `POST /api/tasks/projects/[projectId]/meetings/[meetingId]/decisions` | Record a decision (writes the tasks)        |
| `POST …/meetings/[meetingId]/decisions/[decisionId]/undo`             | Undo one decision                           |
| `POST /api/tasks/projects/[projectId]/meetings/[meetingId]/end`       | Finish: recap to Discord, meeting kept      |

Decision body: `{ step, action: 'note' | 'change' | 'sort' | 'create', taskId?, note?, patch?, items? }`; tasks must
be in the project; `sort` takes up to 100 `{ taskId, patch }` (the sort view's `finish` items).

- Discord: `meeting_recap` added per the checklist (`DISCORD_EVENT_TYPES`, embed in `payload.ts`, option in
  `ProjectSettingsIntegrations.vue`, OpenAPI enums of both webhook routes). Embed: "Meeting recap: <name>", per-person
  lines, fields Wins / Decisions / Duration, link to the history page.
- MCP (`server/mcp/tools/tasks.ts`): `get_meeting_agenda` (`project`, `start`: preview, or start/resume and return the
  meeting with ids) and `record_meeting_decisions` (`meeting`, decisions by task key with `note` or fields `priority`,
  `status`, `dueDate`, `assignee`; `end: true` finishes and sends the recap). Documented in `docs/mcp.md`.

## UI

- `components/tasks/TaskMeeting.vue` (overlay, loaded lazily): top bar (name, timer, `decided/total cards`, End),
  agenda column, stage, decisions column (desktop ≥ 1280). Cards: big title, context line (why it is stuck, epic,
  created), options with keys `1`–`4`; `→` next / skip, `←` back, `N` new task, `Z` undo last, `Esc` closes (the
  meeting stays open; Start resumes it). Phones: a step bar (`Step 2 of 6`, ‹ ›), one card per screen, decisions behind
  a count button.
  - Stuck: Still on track · New date (picks a date, default +7 days) · Someone else takes it (person) · To backlog.
  - Ready, nobody on it: one button per suggested person (who worked on that epic/type, from 12D's owner hints, else
    the first members) plus a person picker, Not now, To backlog.
  - New this week: Priority / Start / Who chips (12D's columns), Save card; "Sort all N on a board instead" opens
    `TaskSortRounds` with `taskIds`, `closeLabel="Back to meeting"`, `applyChanges: false`; its `finish` items become
    one `sort` decision.
  - Missing tasks: New task (the quick-create dialog for the project); each created task is logged. A link to the
    library replaces the hint once 12F exists.
  - Recap: per-person lists, Finish and send recap.
- `components/tasks/TaskMeetingCard.vue` in the views column (desktop aside and phone sheet) when one project is
  filtered; header **Meeting** button next to Sort.
- Tasks settings: **Meeting** tab (name, weekday, time, time zone; admins edit, members read) with a link to the
  history.
- `pages/tasks/meetings.vue`: past meetings of a project (date, length, decisions, wins) with the recap of each
  (`?meeting=<id>` opens one).

## Files

- Create `server/database/schema/task-meetings.ts` + migration; `lib/task-meeting.ts`;
  `server/services/tasks/meeting-agenda.ts`, `server/services/tasks/meetings.ts`; the routes above;
  `taskMeeting*Schema` in `server/utils/task-input.ts`; regenerate OpenAPI.
- Edit Discord (`events.ts`, `payload.ts`, `ProjectSettingsIntegrations.vue`, webhook route enums).
- Edit `server/mcp/tools/tasks.ts` (+ tool list test), `server/mcp/server.ts` (instructions line), `docs/mcp.md`.
- Tests: `tests/task-meeting.test.ts` (pure), `tests/discord-payload.test.ts` (recap embed),
  `tests/integration/task-meetings.test.ts` (agenda, start/resume, decisions, undo, end + Discord queue, access),
  `tests/mcp-meeting-tools.test.ts`.
- UI: `components/tasks/TaskMeeting.vue`, `TaskMeetingCard.vue`, `TaskMeetingSettings.vue`, `pages/tasks/meetings.vue`,
  edits in `pages/tasks/index.vue`, `pages/tasks/settings.vue`; `tests/e2e/tasks-meeting.spec.ts` (desktop + phone).

## Steps

- [ ] Plan (this file), claim, draft PR.
- [ ] Schema + migration, `lib/task-meeting.ts` + unit tests.
- [ ] Agenda + meeting services, routes, OpenAPI, integration tests.
- [ ] Discord `meeting_recap`, MCP tools, docs.
- [ ] UI (overlay, card, button, settings tab, history), Playwright desktop + phone.
- [ ] Gates, review (code-review, high), ready.

## Decisions made without the user

1. **Epics have no comments**, so the recap is not posted on epics: it is kept on the meeting history page
   (`/tasks/meetings`) and posted to Discord. When epic comments exist, `endMeeting` can add one per epic touched
   (`meetingRecap` already knows the tasks).
2. **The agenda is frozen when the meeting starts** (extra `agenda` and `since` columns), so a card does not vanish
   once decided and Undo stays reachable. Tasks are shown as they are now.
3. **One open meeting per project.** Start resumes it (two people can run it from two screens); one left open for more
   than 12 hours is closed without a recap when the next one starts.
4. **"Since last meeting"** starts at the previous meeting's end; without one, 7 days back; never more than 31 days.
5. **Stuck without 12A** means overdue, or In progress / Review with no status change for 7 days. Waiting and blocked
   plug in through `STUCK_PROVIDERS`; "Ready" through `READY_FILTERS`.
6. **Stuck options** are Still on track, New date, Someone else takes it and To backlog (the mock's "Chase it" and
   "Split it up" become New date and the N new task key: there is no chase-task concept to build on).
7. **Undo is per decision and refuses tasks changed since** (they are listed); undoing a created task deletes it
   (restorable for 24 hours). Undoing Won't do reopens the task; a repeating task's next occurrence stays.
8. **Decisions and Undo only while the meeting is open.** The recap is what was decided when it ended.
9. **Missing tasks offers New task only**: Stage 12F (library) is not on this base. The step says so and 12F replaces
   it with its picker.
10. **No per-workspace switch for Meeting** (the README allows one while it is tried): the button is quiet and harmless
    (nothing happens until someone presses Start).
11. **Any project member can run a meeting** (they can change these tasks anyway); only project admins change its
    name and time.
12. **On phones the header has no Meeting button** (Sort, layouts and settings already fill it and squeeze the view
    title); the meeting card in the views sheet starts it there. From 640px the header button shows.
13. **Re-deciding a card is allowed**: a second decision on the same card is logged after the first (both stay in the
    log; Undo works per decision), so a mistake can be corrected without Undo.
14. **Time zone** of the meeting is set in its settings (the saving admin's browser zone by default); "today" for
    overdue is measured in it.
15. **A decision racing with End is in the recap (#281).** No lock is held while tasks are written (the bulk service
    uses its own transactions, and a held row lock plus a bulk connection per decision could drain a small pool).
    Instead a decision or undo first adds itself to `task_meeting.in_flight` (only while the meeting is open, in one
    `UPDATE … WHERE ended_at IS NULL`), writes its tasks, then removes itself and appends the decision under the row
    lock. End ends the meeting under the same lock; while entries are in flight it does not post the recap, and the
    last of them to finish posts it, with its change in it. Entries older than 2 minutes at End are treated as left
    behind by a crash and not waited for; if End held the recap for an entry that never finishes, the next meeting
    summary read (the card) posts it once the entry is 2 minutes old. End's own answer waits up to 3 s for the
    entries, so the end screen shows the recap Discord gets. A stale meeting closed by the next Start clears its
    entries (no recap, as before). New migration (0123, one column).
16. **Workspace switch for Sort and Meeting (#273).** Owners and admins can hide each tool in Workspace settings →
    General → Tasks planning (`organization.settings.tasksSortEnabled` / `tasksMeetingEnabled`, on by default, no
    migration). Off hides the buttons, the Sort banner and the meeting card; `GET …/sort` and `GET …/meeting` say
    `enabled: false`. The API and the MCP tools keep working: it is a way to keep the board quiet while the tools are
    tried, not a permission.
