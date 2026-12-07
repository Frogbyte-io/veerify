# Stage 05 — Due dates, following, reminders, recurrence and task from Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The v1 extras: due dates everywhere tasks are listed (Overdue / Today / Next 7 days), following a task,
due-date reminders, recurring tasks and "Create task" from an Inbox conversation.

**Architecture:** Start and due dates (`task.start_date` / `task.due_date`, the API and the Timeline) shipped in 04B.
Stage 05 is over the ~3000-line budget for one PR, so it ships as two stacked PRs split by feature:

- **05A — due dates, following, reminders** (`agent/TASKS-05A-due-dates`, this PR, stacked on 04B):
  - due dates on cards, in the list layouts and in quick-create; Overdue in red;
  - a `due` filter on the project board/list, All projects and My tasks, and "Group by due date" on My tasks;
  - `task_follower`, automatic following, Follow on the task page, notifications for followed tasks;
  - `task_reminder` and the `tasks:due-reminders` scheduled job: a reminder on the due date for assignees (owner for
    personal tasks) at the hour set in notification settings.
- **05B — recurrence, custom reminders, task from Inbox** (`agent/TASKS-05B-recurrence-inbox`, stacked on 05A):
  - `task.recurrence` and `task.previous_task_id`, the next occurrence created on Done, Repeat in quick-create and on
    the task page;
  - custom reminders on the task page (`task_reminder.kind = 'custom'`, same job);
  - `task.inbox_conversation_id`, "Create task" on an Inbox conversation and its linked tasks.

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, Nitro scheduled tasks
(`server/services/scheduler`), vitest (unit + `tests/integration`), Playwright, Options API pages and components.

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Dates, recurrence, reminders and following; Views → My
tasks; Inbox conversation; Notifications). Base: the stage 01–04 plans.

## Decisions (builder's call, recorded here)

- **Due buckets** (`lib/task-due.ts`, shared by server and pages), from the viewer's calendar date `today`:
  - `overdue` — due before today and not Done;
  - `today` — due today;
  - `next7` — due tomorrow through today + 7 ("Next 7 days");
  - `later` — due after that;
  - `none` — no due date;
  - `past` — due before today but Done ("Earlier"). A Done task is never overdue; this bucket exists only so
    grouping places it somewhere and is not offered as a filter.
- **Group order** on My tasks: Overdue, Today, Next 7 days, Later, Earlier, No due date; empty groups are left out.
  Inside a group, tasks are sorted by due date, then task number.
- **The `due` filter** takes the bucket names except `past` (`overdue | today | next7 | later | none`) on all three
  scopes and is saved with views like the other filters. Lists are filtered on the server, so the client sends its
  calendar date as `today=YYYY-MM-DD` with every list request that carries `due` (the server falls back to the UTC
  date when it is missing). This is the only place the server needs "today" of a viewer.
- **Cards and rows:** the due date shows as "Due 9 Dec" (year only when not this year); Overdue in red with a clock
  icon, Today in amber. The project list layout gets a sortable Due column (empty dates last both ways);
  `TaskGroupedList` gets a Due column too.
- **Quick-create** gets a Due date field (no start date: the task page and the timeline set that).
- **Following** (`task_follower`, PK `(task_id, user_id)`):
  - The creator, every added assignee and every newly mentioned person follow automatically (also for personal tasks,
    where only the owner ever follows; moving a task to personal removes every other follower).
  - Unassigning someone does not unfollow them. Anyone who can open the task can follow or unfollow it.
  - Writes run under the task space lock (`lockTaskSpaces` + `lockedTaskRow`), like every task write. Following
    changes nothing others see, so it publishes no `tasks.changed`.
  - Follow is a button on the task page header of project tasks ("Follow" / "Following", with the number of
    followers); personal tasks show no button.
- **Notifications for followed tasks** — one type `task_activity` with one preference toggle `taskFollowing`
  ("Tasks you follow", on by default) in Settings → Notifications:
  - status changes (PATCH and board moves): "Mara moved VEER-3 to Done";
  - new comments, internal ones included (everyone who can open a project task can read its internal comments; they
    only never leave Veerify): "Mara commented on VEER-3" with the plain-text excerpt;
  - assignee changes: "Mara changed the assignees of VEER-3".
  - Never to the actor, never to someone who gets the more specific `task_assigned` or `task_mention` for the same
    write, and only while the task is still in the project with Tasks on and the follower can open it (checked
    right before each notification). Links carry `?project=`. Personal tasks send none (only the owner acts).
- **Reminders** (`task_reminder`: `id`, `task_id`, `user_id`, `kind` (`due` now, `custom` in 05B), `due_date`
  (for `due`), `remind_at`, `sent_at`, `created_at`; unique `(task_id, user_id, due_date)` for `kind = 'due'`):
  - A due reminder goes to each assignee of a project task (who can still open the project, with Tasks on) and to
    the owner of a personal task, on the due date in their timezone, at their reminder hour (default 09:00). Done or
    deleted tasks never remind. Unassigned project tasks remind nobody in 05A; from 05B they remind their followers (**question 1, decided**).
  - The job `tasks:due-reminders` runs every 15 minutes in 05A (`*/15 * * * *`) and every 5 from 05B, for custom
    reminders (`*/5 * * * *`, plus `/api/cron/tasks-due-reminders` for
    external schedulers, like the other jobs). It reads open tasks due within a day of the UTC date, and for each
    recipient whose local date is the due date and whose local hour has reached their reminder hour, opens one
    transaction that takes the task's space lock, re-reads the task (same space, not Done or deleted, same due
    date), the recipient's assignment, Tasks on and their access, then inserts the `due` row (`on conflict do
nothing`) and the notification together; realtime and push go out after the commit. So a reminder is sent
    once per person and due date, also with several app instances, a failed notification is retried on the next
    run, and a task changed after the scan never reminds someone it no longer concerns. Moving the due date to another day reminds again on the
    new day. A due date set for today after the reminder hour reminds at the next run.
  - Notification type `task_due`, preference `taskDueReminders` ("Due-date reminders", on by default), title
    "VEER-3 is due today", the task title as body, a link with `?project=` for project tasks. Web push follows.
  - **Reminder hour and timezone:** Settings → Notifications gets an hour select (`taskReminderHour`, 0–23) next to the
    toggle. The timezone (`taskReminderTimeZone`) is the browser's, sent once per app load by the Tasks pages and the
    notification settings page (so it follows the user when they travel), and shown read-only under the hour select. No timezone picker (**question 2, decided**). Without a recorded timezone, UTC.
- **Migration:** one migration `0086` with `task_follower` and `task_reminder`. Existing tasks get no follower rows
  (nobody followed before this stage); new activity fills them.

## Questions (decided 2026-12-07)

1. **Who gets the default due-date reminder?** Decided: an assigned project task reminds only its assignees; a project
   task with no assignee reminds its followers (once per person and due date, eligibility and access re-checked
   under the space lock at claim time); a personal task reminds only its owner. Built in 05B.
2. **Timezone for reminders.** Decided: the browser timezone last seen on a Tasks page or in notification settings,
   shown read-only; no picker.

## Global Constraints

- `createError()` for every server error with `data: createErrorResponse(ErrorCode.X, msg)`; success via
  `createSuccessResponse(data)`; POST that creates returns 201.
- Every route file has an `@openapi` block (tags `[Tasks]`, the cookie/API-key sentence, `security` list; cron routes
  tag `[Internal]`); then `yarn openapi:generate`; `yarn openapi:check` passes.
- Schema changes only via `yarn db:generate` (next migration `0086`), then `yarn db:migrate`. Never hand-edit SQL.
- Notification preferences: a new key goes into `PREFERENCE_KEY_BY_TYPE`, `DEFAULT_PREFERENCES` (GET), the zod schema
  (PUT) and `SettingsNotifications.vue` together.
- Scheduled jobs: `defineScheduledTask` in `server/services/scheduler/tasks/`, a Nitro task in `server/tasks/`, a cron
  route in `server/api/cron/`, and the name in `nuxt.config.ts` `scheduledTasks`. No new infrastructure.
- Options API only, `<Skeleton>` while loading, `components/ui` untouched, every UI workflow in Playwright.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Notifications never leak a task to someone who cannot open it: follower and reminder recipients are re-checked
   against project access (and Tasks on) at send time → integration tests in Tasks 3 and 4.
2. A reminder is sent once per person and due date, at the right local day and hour, never for Done or deleted
   tasks, and only when the preference is on → unit tests (timing) and integration tests (sweep) in Task 4.
3. The `due` filter and grouping agree with each other and with the viewer's calendar date, not the server's →
   unit tests in Task 1, integration tests in Task 2, Playwright in Task 6.
4. Following writes take the task space lock and a task moved to personal keeps only its owner as follower →
   integration tests in Task 3.

---

# Part 05A — due dates, following, reminders (this PR)

### Task 1: Due helpers and view state

**Files:**

- Create: `lib/task-due.ts`; Test: `tests/task-due.test.ts`
- Modify: `lib/task-views.ts` (`due` filter on every scope, `group: due` on `mine`), `lib/tasks-view.ts`
  (`TaskFilters.due`, `MyTaskFilters.due`, list params send `due` + `today`, `dueDate` sort key), tests
  `tests/task-views.test.ts`, `tests/tasks-view.test.ts`

**Interfaces:**

- `DUE_BUCKETS = ['overdue','today','next7','later','past','none']`, `DUE_FILTERS` (without `past`),
  `DUE_LABELS`, `dueBucket(task: { dueDate; status }, today)`, `dueRange(filter, today)` →
  `{ from?; to?; open?; none? }` (inclusive calendar dates; `open` also leaves out Done), `groupTasksByDue(tasks, today)`,
  `dueTone(task, today)` → `'overdue' | 'today' | null`, `formatDueDate(date, today)` ("9 Dec", "9 Dec 2027").

- [ ] Write failing tests (buckets around month ends, `past` for Done, group order and sort, `formatDueDate`,
      `due` in views round-trips and invalid values fall back, list params carry `today` only with `due`).
- [ ] Implement; run → PASS; commit `feat(tasks): due buckets, the due filter and group by due date`.

### Task 2: `due` on the list routes

**Files:** `server/utils/task-input.ts` (`due`, `today` on the three list schemas), `server/services/tasks/tasks.ts`
(`listTasks`, `listTasksAcross`), `server/api/tasks/mine.get.ts`, `server/api/tasks/all.get.ts`,
`server/api/tasks/projects/[projectId]/index.get.ts` (OpenAPI), `tests/integration/task-due.test.ts`.

- [ ] Integration tests: each filter on `listTasks` and `listTasksAcross` around a fixed `today`; Done tasks are
      never `overdue`; `none` returns only undated tasks.
- [ ] Implement; `yarn openapi:generate`; commit `feat(tasks): filter task lists by due date`.

### Task 3: Following

**Files:** `server/database/schema/tasks.ts` (`taskFollower`, `taskReminder`; migration `0086`),
`server/services/tasks/followers.ts`, `tasks.ts` / `comments.ts` / `mentions.ts` / `transfer.ts` (auto-follow and
cleanup), `server/api/tasks/projects/[projectId]/[taskRef]/followers.get.ts`, `follow.post.ts`, `follow.delete.ts`,
`server/utils/task-realtime.ts` (`notifyTaskFollowers`), `server/utils/notifications.ts`, the preference routes,
`components/settings/SettingsNotifications.vue`, `pages/tasks/[key].vue`, the PATCH / move / comment routes;
tests `tests/integration/task-followers.test.ts`, `tests/task-notifications.test.ts`.

- [ ] Integration tests: creator, added assignees and new mentions follow; follow/unfollow is idempotent; a task
      moved to personal keeps only its owner; recipients leave out the actor, people notified more specifically
      and followers without access.
- [ ] Implement; commit `feat(tasks): follow tasks and notify followers`.

### Task 4: Due-date reminders

**Files:** `server/services/tasks/reminders.ts` (`reminderDueNow`, `runTaskDueReminders`),
`server/services/scheduler/tasks/task-due-reminders.ts`, `server/tasks/tasks/due-reminders.ts`,
`server/api/cron/tasks-due-reminders.get.ts`, `nuxt.config.ts`, notification preference keys
(`taskDueReminders`, `taskReminderHour`, `taskReminderTimeZone`), `lib/task-time-zone.ts` (send the browser
timezone), `SettingsNotifications.vue`; tests `tests/task-reminders.test.ts`,
`tests/integration/task-reminders.test.ts`.

- [ ] Unit tests for `reminderDueNow` (zones east and west of UTC, before and after the hour, the day after).
- [ ] Integration tests: sent once per person and due date; again after the due date moves; not for Done, deleted,
      unassigned, Tasks-off or access-lost; respects the preference and hour; personal tasks remind the owner.
- [ ] Implement; commit `feat(tasks): due-date reminders`.

### Task 5: Due dates in the UI

**Files:** `components/tasks/TaskDueDate.vue`, `TaskCard.vue`, `TaskGroupedList.vue`, `TaskQuickCreateDialog.vue`,
`TaskAllProjects.vue`, `pages/tasks/index.vue`, `pages/tasks/mine.vue`.

- [ ] Due on cards and rows, Due column and sort, `due` filter selects, "Group by due date", Due date in
      quick-create; commit `feat(tasks): due dates on cards, lists and quick-create`.

### Task 6: Playwright and verification

**Files:** `tests/e2e/tasks-due.spec.ts`.

- [ ] Quick-create with a due date; overdue card in red; list Due column sorts; `due` filter on the board and on
      My tasks; My tasks grouped by due date; Follow / Unfollow; a follower gets a notification when another member
      comments; reminder settings save.
- [ ] Gates: `yarn typecheck`, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, unit,
      task integration tests, `tests/e2e/tasks-*.spec.ts` with `--workers=2`.

---

# Part 05B — recurrence, custom reminders, task from Inbox (`agent/TASKS-05B-recurrence-inbox`, stacked on 05A)

## 05B decisions (builder's call, recorded here)

- **One migration `0084`:** `task.recurrence` (jsonb, null = does not repeat), `task.previous_task_id` (FK to `task`,
  set null) with a **unique** index, `task.inbox_conversation_id` (FK to `conversation`, set null) with an index, and
  the pending-reminder index on `task_reminder (remind_at) where sent_at is null` for the custom-reminder query.
- **Repeat rules** (`lib/task-recurrence.ts`): `{ freq: daily | weekly | monthly, interval: 1..99, weekdays: 0..6[]
(weekly only, Monday-based weeks), fromCompletion: boolean }`. Monthly rules keep their day of month
  (question 3, decided): the rule stores `monthDay`, set by the server from the due date when the rule is set or the
  user moves the due date (never sent by the client, and not logged as a rule change), carried to every occurrence and
  clamped per month only: 31 Jan → 28 Feb (29 in a leap year) → 31 Mar. "After done" rules count from the completion
  day instead.
- **Next occurrence** (`server/services/tasks/recurrence.ts`), in the transaction that moves a task into Done (PATCH or
  board move), under the space lock the write already holds:
  - The due date moves on from the due date, or from the completion date for "after done" rules and tasks without
    a due date. The completion date is the completing user's calendar date in their reminder timezone (UTC when
    none is recorded). A start date keeps its distance to the due date.
  - It copies the space, type, priority, title, description, epic, assignees, followers and the rule, starts in Todo
    at the end of the column, gets the next key and records `created` with `fromKey`. Mentions in the copied
    description are restored without notifications; nobody is notified about the new occurrence (it shows through
    `tasks.changed`).
  - **At most one next occurrence per task:** the unique index on `previous_task_id` plus an existence check under the
    lock. Moving a task out of Done and back, two completions racing, or a completion racing a board move never
    create a second one (`on conflict do nothing`). A deleted next occurrence is not re-created.
  - Changing the rule records `recurrence_changed`. Personal tasks repeat too. No GitHub fields exist yet to skip.
- **Custom reminders:** "Remind me" on the task page takes a local date and time (sent as an ISO instant). Only for
  yourself, in the future, at most 20 pending per person and task; listed with delete. Notification type
  `task_reminder` ("Reminder: VEER-3"), not gated by the due-date toggle (you asked for it), still off with
  "in-app notifications" off. The reminder job, now every 5 minutes so custom reminders arrive close to their time, also sends
  due custom reminders, oldest first (the pending index),
  each in one transaction that locks the task's space, re-reads the reminder (`for update`, still unsent) and the
  live task, re-checks Tasks on and the recipient's access, then marks it sent and inserts the notification
  together; realtime and push after the commit. A reminder whose task is Done or deleted, or whose recipient lost
  access, is marked sent without a notification (it never fires later). Moving a task to personal deletes other
  people's pending reminders.
- **Personal task patches** never take `inboxConversationId` (create-only, like project tasks), so a link always
  went through the conversation access check.
- **Task from Inbox:**
  - `inboxConversationId` on task create (like `feedbackId`): the caller must open the conversation
    (`requireConversationAccess`). A project task may link only a conversation of that same project (the task route
    already requires opening the project with Tasks on), so its content only lands where Tasks is on and the creator
    has access; a personal task may link any conversation the caller can open. Create-only (not patchable).
  - The conversation's Details panel gets a Tasks section: its linked tasks the viewer can open (tasks of projects
    they open with Tasks on, and their own personal ones) and "Create task", which opens quick-create defaulting to
    the conversation's project when the viewer can create tasks there, else Personal. The subject is offered as the
    title only while Personal is selected (project members may not open the Inbox).
  - The task page shows the linked conversation (subject, link to the Inbox) only when the viewer can open it.

- **Due reminders for unassigned tasks (question 1, decided):** a project task with no assignee reminds its followers
  on the due date. The scan picks assignees, or followers when there are none; the claim re-reads both under the space
  lock (a task assigned after the scan reminds only its assignees; an unassigned one only people still following) and
  re-checks the follower's access.

## Questions (05B, decided 2026-12-07)

3. **Monthly repeats** keep their original day of month (stored anchor day, clamped per month).
4. **No notification** when the next occurrence is created; it appears on boards through `tasks.changed`.
