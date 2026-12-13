# Stage 12J: epic page

Issue #294. Built from `main` after every Stage 12 stage merged. The approved mock is the epic panel with its "What's
new for epics" list; that list is the scope.

## Goal

An epic opens like a task: in the Tasks page's docked pane (from 1024px) or the sheet, and large in ⤢ full view, from
the Tasks page (the header when the list is filtered to an epic), the project side column's epic list, the Map (an
epic's map header), the Meeting (a card's epic) and the epic links inside the panel itself (parent, epics inside).
`/tasks/epics/<key>` stays the epic's full page. The epic gets a lead, a formatted description with an AI summary when
long, progress with Waiting / Blocked and a "Target at risk" hint, its tasks grouped by state, the epics inside it,
comments with @mentions and, in the full view, its activity history.

## How an epic is opened

- The Tasks page already opens a task with `?task=<key>&taskProject=<projectId>` (pane, sheet) and `&full=1` (modal).
  An epic uses the same parameters with its key (`KEY-E<n>`; `parseEpicRef` never matches a task key and the other
  way round), so every place that opens the pane, the sheet or the modal opens epics too, Back and Close work the same
  and a link to the list with an epic open is shareable.
- `pages/tasks/index.vue`: `openIsEpic` (`isEpicKey(openTaskKey)`) picks `TaskEpicPanel` instead of `TaskDetailPanel`
  (docked and sheet), and `TaskFullModal` shows `TaskEpicFullView` instead of `TaskFullView` for an epic key (no
  previous / next: epics are not in the list's order). Open as page: `/tasks/epics/<key>?project=`.
- `lib/task-epic.ts` `epicPanelQuery(query, epic)` builds the query that opens an epic over the current list; used by
  the page for the header link (list filtered to one epic: "Open epic"), the side column (an open button on the active
  epic, emitted as `open-epic`), the Map (`open-epic` from the epic map's header) and the panel's own epic links.
- Meeting: a card's epic badge is a button that opens the epic in a `TaskEpicPanel` sheet over the meeting.

## Data model (`server/database/schema/tasks.ts`, additive; migration with `corepack yarn db:generate`)

`epic` gets:

| Column                           | Type                    | Meaning                                      |
| -------------------------------- | ----------------------- | -------------------------------------------- |
| `lead_user_id`                   | text → user, `set null` | The epic's lead (optional)                   |
| `description_summary`            | text, null              | AI summary (12K's rule and job)              |
| `description_summary_hash`       | text, null              | SHA-256 of the description it was written of |
| `description_summary_at`         | timestamp               | When                                         |
| `description_summary_tried_hash` | text, null              | Last attempt's description hash              |
| `description_summary_tried_at`   | timestamp               | Last attempt                                 |

New tables:

- `epic_comment (id, epic_id → epic cascade, author_user_id → user set null, kind 'comment' | 'recap', meeting_id →
task_meeting set null, body, created_at, updated_at, deleted_at)`; index `(epic_id, created_at)`; unique partial
  `(epic_id, meeting_id)` where `kind = 'recap'` (one recap per meeting and epic).
- `epic_activity (id, epic_id → epic cascade, actor_user_id → user set null, kind, data jsonb, created_at)`; index
  `(epic_id, created_at)`. Kinds: `created`, `title`, `description`, `status`, `target_date`, `lead`, `area`,
  `parent`, `comment_deleted`.

## Server

- `server/services/tasks/epics.ts`: `EpicDto` gains `leadUserId`, `lead` (`{ id, name, image }` or null) and
  `summary` (`{ text, generatedAt }` or null, shown only while written from the current description, like tasks).
  `createEpic` / `updateEpic` accept `leadUserId` (must be able to open the project, else 400 `EPIC_LEAD`), record
  `epic_activity` rows for what changed (in the same transaction) and take an `actorUserId`.
- `server/services/tasks/epic-comments.ts` (new): list (oldest first, recaps included), create, edit own, delete own
  (project admins any). Mentions use `@[Name](user:<id>)` (`lib/task-mentions.ts`); newly mentioned people (in the
  text now, not before this edit) must be able to open the project (400), at most 50. No mention table: "new" is the
  difference between the old and the new text, under the epic row lock.
- Notifications (`server/utils/task-realtime.ts`, `notifyEpicComment`): mentioned people get `task_mention`
  ("X mentioned you in KEY-E3"); the lead, the creator and earlier commenters get `task_activity` ("X commented on
  KEY-E3"), never the actor or someone already told, only people who can open the project with Tasks on. Link:
  `/tasks/epics/<key>?project=<id>`.
- `server/services/tasks/epic-activity.ts` (new): `recordEpicActivity(tx, epicId, actor, entries)` and
  `listEpicActivity(epicId)` with actor names.
- Recap comments (12H): when a meeting's recap goes out (`queueMeetingRecap`, all three places), `postEpicRecaps`
  groups the meeting's live decisions by the epic their tasks are in now and inserts one `kind = 'recap'` comment per
  epic (author: who started the meeting; body: "Decided in <meeting name>:" and one line per decision,
  `decisionText`). Best effort, never throws, idempotent through the unique index. No notifications (the meeting was
  the conversation).
- Summary job (`server/services/tasks/summary.ts`): `runTaskSummaries` also claims epics (same rule, debounce, retry,
  key and budget; `runEpicSummaries`, half the batch each), so `tasks:summaries` covers both. Same `cleanTaskSummary`.
- Routes (`server/api/tasks/projects/[projectId]/epics/[epicRef]/`), all `requireTasksAccess` (project access with
  Tasks on; personal keys work), OpenAPI documented:
  - `GET comments`, `POST comments`, `PATCH comments/[commentId]`, `DELETE comments/[commentId]`
  - `GET activity`
  - the epic's GET / PATCH / POST describe `leadUserId`, `lead`, `summary`.
- MCP: personal keys reach every route through `call_api`; `docs/mcp.md` lists the epic page routes. The OAuth
  connection's tools are unchanged.

## Pure logic (`lib/task-epic.ts`, unit tested in `tests/task-epic.test.ts`)

- `isEpicKey(ref)`, `epicPanelQuery(query, epic)`.
- `epicProgress(tasks)`: `{ total, done, inProgress (in progress + review), waiting, blocked (readiness blocked),
todo }` from the epic's live tasks.
- `epicTaskGroups(tasks)`: In progress (in progress, review), Waiting / Blocked, To do (the rest of open), Done.
- `epicTargetRisk(epic, tasks, today)` — the "Target at risk" rule, kept simple on purpose:
  - nothing when the epic is closed, has no target date or no open tasks;
  - **Target passed** when the target date is before today and tasks are open ("Target passed: N open tasks");
  - **Target at risk** when the target is within `EPIC_RISK_DAYS` (14) days and at least one open task of the epic is
    Blocked (needs open tasks); the hint names the blocked task with the most open needs ("KEY needs 2 open tasks").
- `epicActivityText(entry)`: one line per activity row.

## UI

- `TaskEpicPanel` (new, in `TaskPanelFrame`): bar `KEY · Project · Epic`, Close epic / Reopen, ⤢, ⋯ (Open full page,
  Copy link); title with an epic icon; `TaskEpicBody`.
- `TaskEpicBody` (new, shared by the panel and the full view):
  - chips (12L's `TaskPropertyChip`): status (Open / Closed), Lead (`+ Lead` when empty; project members), Target
    date (date input + Clear), Area (the project's areas; "From parent" when inherited);
  - context line: Inside <parent> · N epics inside · + Parent (a picker of top-level epics; hidden while the epic has
    epics inside);
  - progress bar (done / in progress / waiting / blocked) with counts and the risk hint;
  - AI summary (`TaskDescriptionSummary`) and the description (`TaskMentionText`, images included), clamped with Show
    more (`TaskDescriptionClamp`); full view: Edit to change it (`TaskMentionTextarea`);
  - Tasks · N with + Task (`TaskQuickCreateDialog` with the epic preset), From library (`TaskLibraryDialog` for the
    epic), Map (the epic's map); grouped In progress, Waiting / Blocked, To do, Done (collapsed, "show"); a row opens
    the task (the panel: in the pane; elsewhere: its page);
  - Epics inside, each with its done / total;
  - Comments (`TaskComments` with `internal-toggle=false`; recaps get a left accent and the meeting name).
- `TaskEpicFullView` (new): the body plus title editing, Delete, Close / Reopen, and Activity (full view only).
  `pages/tasks/epics/[key].vue` wraps it, like `/tasks/[key]` wraps `TaskFullView`.

## Tests

- Unit: `tests/task-epic.test.ts` (progress, groups, risk rule, activity text, keys).
- Integration: `tests/integration/epic-page.test.ts`: lead (set, refused for a non-member, cleared when the user is
  deleted), activity rows, comments (create, mention check, edit only own, delete own / admin, new-mention diff),
  recap comments from a meeting (once per epic), epic summaries in the job (written, stale hidden).
- Playwright `tests/e2e/tasks-epic-page.spec.ts` (desktop 1280 and phone 390): the epic opens in the pane from the
  header link, chips save (lead, target), a comment with a mention posts, ⤢ opens the full view with Activity, the full
  page closes and reopens the epic.

## Decisions made without the user

1. **Epics reuse the task's URL parameters** (`?task=KEY-E<n>&taskProject=…`, `&full=1`) instead of a new `?epic=`.
   Every place that opens the pane, the sheet or the large view, Back, Close and shared links work for epics without
   a second set of wiring, and epic keys never collide with task keys (`parseEpicRef` / `parseTaskRef`).
2. **The side column is left as it is** (an epic there stays a filter). With an epic filtered, the list's header shows
   **Open epic** next to the title, which is one click from the column. #287 is changing that column's epic list in
   parallel (nesting); a second button in the same rows would collide with it.
3. **No mention table for epic comments.** Who to notify is the difference between the text before and after the
   write, decided under the epic's row lock. Tasks keep `task_mention` because descriptions and GitHub sync need the
   stored rows; epics have neither, so a table would only duplicate the text.
4. **Who hears about an epic comment:** mentioned people (`task_mention`) and the lead, the creator and earlier
   commenters (`task_activity`), checked for project access right before sending. Epics have no followers list; these
   three are the people who care, without a new table and settings. Notifications link to the epic's page.
5. **Recap comments** are written when the meeting's recap goes out (the same three places that queue the Discord
   recap), grouped by the epic each task is in at that moment, one per meeting and epic (unique index), authored by
   whoever started the meeting and without notifications. `meeting_id` has no foreign key, so a recap outlives the
   meeting row.
6. **Epic images use `task_image`** with a new nullable `epic_id` (a row has a task or an epic). The read route, the
   markdown and the cleanup stay one path; an epic's images are served to anyone who can open the project's Tasks and
   are cleaned up once the epic is deleted. The panel shows images; uploading is in the full view's editor.
7. **Progress and the risk hint are computed in the browser** from the epic's task list (`lib/task-epic.ts`), which the
   page loads anyway, so the epic DTO and list reads stay as cheap as before. The rule is deliberately simple
   (target passed with open tasks, or target within 14 days and a blocked task) and unit tested; agents can apply it
   from the same data.
8. **Epic summaries run in the same `tasks:summaries` job** (`runEpicSummaries` after `runTaskSummaries`), with the
   same rule, debounce, retry and budget, so there is no new job or setting.
9. **Activity rows are written in the update's transaction** against the locked row, only for fields that really
   changed. Tasks moving in or out of an epic stay in the tasks' own activity.
10. **The large view of an epic has no previous / next**: epics are not part of the list's order.
11. **From the meeting**, the epic opens in a sheet over it; its ⤢ and task rows open their pages in a new tab, so
    the meeting keeps running.
12. **The OAuth connection's tools are unchanged**; personal-key agents reach every epic route through `call_api`
    (`docs/mcp.md`, "Write an update on the epic and tag its lead").
