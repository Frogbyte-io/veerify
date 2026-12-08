# Stage 02 — Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Tasks a team tool: epics with progress, comments with an internal toggle, `@` mentions that notify, links between tasks and feedback posts (with "Create task" on a post and "mark linked feedback completed" on Done), a task activity log and external links on a task.

**Architecture:** Stage 02 is too large for one reviewable PR (six tables, ~17 routes, services, a feedback refactor and the UI: well over 3000 changed lines), so it ships as two stacked PRs:

- **02A — server** (`agent/TASKS-02-collab`): schema, pure helpers (`lib/task-mentions.ts`, `lib/task-activity.ts`), services under `server/services/tasks/`, routes under `server/api/tasks/projects/[projectId]/`, the `task_mention` notification, and the extraction of the feedback status flow into `server/utils/feedback-status.ts` so tasks reuse it.
- **02B — UI** (`agent/TASKS-02B-collab-ui`, stacked on 02A): epic chip/filter/pages, comment thread, mention picker, feedback links, activity, links, the `taskMentions` toggle, Playwright.

Routes stay thin (`requireTasksAccess` + a shared `loadRouteTask` helper), services own the transactions, and every task write that touches positions or numbers keeps the per-project advisory lock from 01A (`lockProjectTasks`, now exported).

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, vitest (unit + `tests/integration`), Playwright (02B), Options API pages (02B).

**Spec:** `docs/plans/2026-12-06-tasks-module/design.md` (Data model, Mentions, Designed for agents later hooks 1–3, Notifications, Views → Epics / Task page / Feedback post). API base: `stage-01a-core-api.md`; UI base: `stage-01b-core-ui.md`.

## Decisions (builder's call, recorded here)

- **Epic keys:** epics take their number from the same `task_counter` as tasks, so a number is used once per project, and are shown as `VEER-E12` (`formatEpicKey`). `VEER-12` never exists when `VEER-E12` does.
- **Mention syntax:** `@[Display name](user:<id>)` in markdown. The scheme before `:` is the mention `kind`; only `user` is accepted now (`MENTION_KINDS`), so agents can be added later as another kind (design hook 1). The stored name is display only; the id is authoritative.
- **Mention rows mirror the current text:** saving a comment or description inserts rows for new mentions (and notifies only those) and deletes rows for mentions that were removed. Re-saving unchanged text notifies nobody. Removing a mention and adding it back later counts as a new mention.
- **Mention validation:** only _newly added_ mentions must pass `hasProjectAccess` (400 otherwise), so an edit never fails because someone mentioned earlier lost access. Nobody is ever notified about a task they cannot open.
- **Epic delete** is a hard delete; tasks keep existing with `epicId` set null by the FK (no per-task activity row for that).
- **Comments** are soft-deleted and drop out of the list; the activity log keeps a `comment_deleted` row. Internal comments are visible to every project member (internal only means "never leaves Veerify").
- **Realtime:** comment, link, activity and feedback-link changes publish the existing `tasks.changed` envelope on `project:<id>`; no new envelope fields.
- **"Mark linked feedback completed"** sets status `completed` on each linked post whose status is not `completed`, through the same function the feedback status route uses. When the project's custom statuses have no `completed` value the endpoint answers 400 and the UI hides the prompt.

## Global Constraints

- `createError()` for every server error, with `data: createErrorResponse(ErrorCode.X, msg)`; success bodies via `createSuccessResponse(data)`; POST that creates returns 201.
- Every route file starts with an `@openapi` block (tags `[Tasks]`, the auth sentence and `security` list of `index.post.ts`); then `yarn openapi:generate`, commit `server/generated/openapi-routes.ts`; `yarn openapi:check` passes.
- Schema changes only via `yarn db:generate` (next migration `0082`). Never hand-edit SQL.
- Ids `text` filled with `crypto.randomUUID()`; enums `text` + `check()`; timestamps `timestamp(...).$defaultFn(() => new Date()).notNull()`.
- Epic statuses: `open`, `closed` (default `open`). Comment body 1..20000 chars. Link kinds: `url` only (`TASK_LINK_KINDS`), `http:`/`https:` URLs ≤ 2000 chars, title ≤ 200.
- Notification type `task_mention`, preference key `taskMentions`, default `true`.
- Activity kinds (exact strings): `created`, `status_changed`, `assignees_changed`, `priority_changed`, `type_changed`, `title_changed`, `epic_changed`, `feedback_linked`, `feedback_unlinked`, `comment_deleted`.
- Out of scope: personal tasks, My tasks/All projects, saved views, timeline, dates, reminders, following, GitHub sync (no comment sync), agents, command palette.
- 02B: Options API only, `<Skeleton>` while loading, `components/ui` untouched, every UI workflow in Playwright.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Mentioning someone who cannot open the project (another org's user, a restricted project's non-member) must be refused with 400 and send no notification → integration test in Task 4.
2. Saving a comment or description twice with the same mention (including two concurrent saves) must notify once → unique constraint + `onConflictDoNothing().returning()`; integration tests in Task 4.
3. A feedback post from another project (same organization, or another organization) must not be linkable or completable through a task, and the error must not say whether it exists → 404 test in Task 5.
4. Assigning a task to an epic of another project must be refused (400), and an epic of another project must 404 through the epic routes → tests in Task 3.
5. Editing or deleting someone else's comment must be refused (403) unless the caller is a project admin deleting → service tests in Task 4 and route tests in Task 7.

---

# Part 02A — server (this PR)

### Task 1: Schema and migration

**Files:**

- Modify: `server/database/schema/tasks.ts`
- Generated: `server/database/migrations/0079_*.sql` + snapshot/journal

**Interfaces:**

- Produces tables:
  - `epic` (`epic`): `id` PK; `projectId` not null FK→project cascade; `number` integer not null; `title` text not null; `description` text not null default `''`; `status` text not null default `'open'` (check `open|closed`); `targetDate` `date('target_date', { mode: 'string' })` null; `createdByUserId` FK→user set null; `createdAt`; `updatedAt`. `uniqueIndex('epic_project_number_idx').on(projectId, number)`.
  - `task.epicId` text null FK→epic set null; `index('task_epic_idx').on(epicId)`.
  - `taskComment` (`task_comment`): `id`; `taskId` FK cascade; `authorUserId` FK→user set null; `githubAuthor` `jsonb.$type<{ login: string; avatarUrl?: string | null } | null>()`; `body` text not null; `internal` boolean not null default false; `createdAt`; `updatedAt`; `deletedAt` null. `index('task_comment_task_idx').on(taskId, createdAt)`.
  - `taskMention` (`task_mention`): `id`; `taskId` FK cascade; `commentId` FK→task_comment cascade null; `kind` text not null default `'user'` (check `kind in ('user')`); `mentionedUserId` FK→user cascade not null; `createdAt`. `unique('task_mention_unique').on(taskId, commentId, kind, mentionedUserId).nullsNotDistinct()`; `index('task_mention_user_idx').on(mentionedUserId)`.
  - `taskFeedbackLink` (`task_feedback_link`): `taskId` FK cascade; `feedbackId` FK→feedback cascade; `createdByUserId` FK→user set null; `createdAt`. `primaryKey(taskId, feedbackId)`; `index('task_feedback_link_feedback_idx').on(feedbackId)`.
  - `taskActivity` (`task_activity`): `id`; `taskId` FK cascade; `actorUserId` FK→user set null; `kind` text not null; `data` jsonb `Record<string, unknown>` not null default `{}`; `createdAt`. `index('task_activity_task_idx').on(taskId, createdAt)`.
  - `taskLink` (`task_link`): `id`; `taskId` FK cascade; `kind` text not null default `'url'`; `url` text not null; `title` text null; `createdByUserId` FK→user set null; `createdAt`. `index('task_link_task_idx').on(taskId)`.
  - Row types `EpicRow`, `TaskCommentRow`, `TaskActivityRow`, `TaskLinkRow`.

- [ ] **Step 1:** Add the tables to `tasks.ts` (same style as the 01A tables).
- [ ] **Step 2: Run** `yarn db:generate` → one `0079_*.sql` that creates exactly these six objects and adds `task.epic_id`; nothing else.
- [ ] **Step 3: Run** `yarn db:migrate` → exit 0; `yarn typecheck` → PASS.
- [ ] **Step 4: Commit** `feat(tasks): add epic, comment, mention, feedback link, activity and link tables`

### Task 2: Pure helpers — mentions, activity diff, epic keys

**Files:**

- Create: `lib/task-mentions.ts`, `lib/task-activity.ts`
- Modify: `lib/tasks.ts`
- Test: `tests/task-mentions.test.ts`, `tests/task-activity.test.ts`, `tests/tasks-lib.test.ts`

**Interfaces:**

- `lib/task-mentions.ts`:
  - `MENTION_KINDS = ['user'] as const`, `type MentionKind`; `type Mention = { kind: MentionKind; id: string; name: string }`
  - `formatMention(mention: Mention): string` → `@[Name](user:id)`; `[`, `]`, `(`, `)` and newlines are removed from the name, empty name becomes `someone`.
  - `parseMentions(body: string): Mention[]` — unique by `kind:id`, first occurrence wins, unknown kinds ignored; ids match `[A-Za-z0-9_-]{1,128}`.
  - `type MentionSegment = { type: 'text'; text: string } | { type: 'mention'; mention: Mention }`; `mentionSegments(body: string): MentionSegment[]` — unknown kinds stay text.
  - `mentionsToPlainText(body: string): string` — every mention becomes `@Name`.
- `lib/task-activity.ts`:
  - `TASK_ACTIVITY_KINDS` (the ten kinds from Global Constraints), `type TaskActivityKind`
  - `type TaskSnapshot = { status: string; type: string; priority: string; title: string; epicId: string | null; assigneeIds: string[] }`
  - `diffTaskActivity(before: TaskSnapshot, after: TaskSnapshot): { kind: TaskActivityKind; data: Record<string, unknown> }[]` — in this order: `title_changed {from,to}`, `status_changed {from,to}`, `type_changed {from,to}`, `priority_changed {from,to}`, `epic_changed {from,to}`, `assignees_changed {added,removed}` (only when either is non-empty; order of ids ignored).
- `lib/tasks.ts`: `EPIC_STATUSES = ['open','closed'] as const`, `EpicStatus`; `formatEpicKey(key, n)` → `VEER-E12`; `parseEpicRef(ref)` → `{ key, number } | null` for `KEY-E<positive int>` any case.

- [ ] **Step 1: Write failing tests:**
  - `parseMentions('hi @[Ann](user:u1) and @[Ann B](user:u1) @[Bot](agent:x)')` → `[{kind:'user',id:'u1',name:'Ann'}]`
  - `formatMention({kind:'user',id:'u1',name:'A [b](c)\n'})` → `'@[A bc](user:u1)'`; round trip `parseMentions(formatMention(m))` → `[m]`
  - `mentionSegments('x @[Ann](user:u1)!')` → text `'x '`, mention, text `'!'`; `mentionsToPlainText` → `'x @Ann!'`
  - `diffTaskActivity` with only title changed → one `title_changed {from:'a',to:'b'}`; same assignees reordered → `[]`; assignees `[u1]`→`[u2]` → `assignees_changed {added:['u2'],removed:['u1']}`; identical snapshots → `[]`
  - `formatEpicKey('VEER',3)==='VEER-E3'`; `parseEpicRef('veer-e3')` → `{key:'VEER',number:3}`; `parseEpicRef('VEER-3')` and `parseTaskRef('VEER-E3')` → `null`
- [ ] **Step 2: Run** `yarn vitest run tests/task-mentions.test.ts tests/task-activity.test.ts tests/tasks-lib.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): mention, activity and epic key helpers`

### Task 3: Epics service and task epic field, activity on task writes

**Files:**

- Create: `server/services/tasks/epics.ts`, `server/services/tasks/activity.ts`
- Modify: `server/services/tasks/tasks.ts`, `server/utils/task-input.ts`
- Test: `tests/integration/task-epics.test.ts`, `tests/integration/task-activity.test.ts`, `tests/task-input.test.ts`

**Interfaces:**

- Consumes: Task 2 helpers; `allocateTaskNumber`, `ensureTaskSettings`.
- `tasks.ts`: export `lockProjectTasks`; `TaskDto` gains `epicId: string | null` and `epic: { id: string; key: string; title: string } | null`; `createTask`/`updateTask` accept `epicId` (must be an epic of the project, else 400 "Epic not found in this project"); `listTasks` query gains `epic?: string /* epic id | 'none' */`, `feedback?: string /* feedback id */`.
- `activity.ts`: `recordTaskActivity(tx: Tx, taskId: string, actorUserId: string | null, entries: { kind: TaskActivityKind; data: Record<string, unknown> }[]): Promise<void>`; `type TaskActivityDto = { id; kind; data; actor: { id; name; image } | null; createdAt: string }`; `listTaskActivity(taskId: string): Promise<TaskActivityDto[]>` oldest first.
  - `createTask` writes `created`; `updateTask` and `moveTask` write `diffTaskActivity(before, after)` in the same transaction.
- `epics.ts`: `type EpicDto = { id; projectId; number; key; title; description; status: EpicStatus; targetDate: string | null; createdByUserId; createdAt; updatedAt; counts: Record<TaskStatus, number>; total: number }`;
  `createEpic(project, actorUserId, input)`, `listEpics(projectId, { status?: EpicStatus })` (ordered by number), `getEpic(projectId, ref /* id or KEY-E<n> */): Promise<EpicDto | null>`, `updateEpic(projectId, epicId, patch): Promise<EpicDto>` (404 when missing), `deleteEpic(projectId, epicId): Promise<void>`. Counts exclude deleted tasks.
- `task-input.ts`: `createEpicSchema { title 1..200 trimmed; description? ≤ 50000; status? EpicStatus; targetDate? 'YYYY-MM-DD' | null }`, `updateEpicSchema` (partial, ≥ 1 key), `listEpicsQuerySchema { status? }`; `epicId: string | null` optional in create/update task; `epic`, `feedback` in `listTasksQuerySchema`; `feedbackId?: string` in `createTaskSchema` (used in Task 5).

- [ ] **Step 1: Write failing tests:** unit — `createEpicSchema` rejects empty title and `targetDate: '2026-13-01'`. Integration:
  - `epics share the task counter: task VEER-1, epic VEER-E2, task VEER-3`
  - `getEpic resolves "veer-e2" and the id; an epic of another project is null`
  - `listEpics counts tasks per status and ignores deleted tasks`
  - `updateTask rejects an epic of another project with 400`
  - `deleteEpic keeps its tasks with epicId null`
  - `listTasks epic=<id> and epic=none filter`
  - activity: `createTask writes created`, `updateTask status+assignees writes status_changed and assignees_changed with the actor`, `moveTask to another column writes status_changed, a reorder inside a column writes nothing`, `updateTask epic writes epic_changed`
- [ ] **Step 2: Run** `yarn vitest run tests/task-input.test.ts` and the integration files → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; existing `task-service.test.ts` still PASS.
- [ ] **Step 5: Commit** `feat(tasks): epics on the shared counter and a task activity log`

### Task 4: Comments and mentions (service + notifications)

**Files:**

- Create: `server/services/tasks/comments.ts`, `server/services/tasks/mentions.ts`
- Modify: `server/services/tasks/tasks.ts` (description mentions), `server/utils/task-realtime.ts`, `server/utils/notifications.ts`, `server/services/push.ts` (`task_mention` high urgency), `server/api/notifications/preferences.get.ts`, `server/api/notifications/preferences.put.ts`
- Test: `tests/integration/task-comments.test.ts`, `tests/task-notifications.test.ts`

**Interfaces:**

- `mentions.ts`: `syncTaskMentions(tx: Tx, params: { projectId: string; taskId: string; commentId: string | null; body: string }): Promise<string[]>` — returns the user ids whose rows were inserted now (`onConflictDoNothing().returning()`); deletes rows of this `(taskId, commentId)` no longer in the body; a new id failing `hasProjectAccess` → 400 "Mentioned person cannot open this project".
- `comments.ts`: `type TaskCommentDto = { id; taskId; author: { id; name; image } | null; githubAuthor; body; internal; createdAt; updatedAt }`;
  `listTaskComments(taskId)`; `createTaskComment(projectId, taskId, actorUserId, { body, internal? }): Promise<{ comment; mentionedUserIds: string[] }>`; `updateTaskComment(projectId, taskId, commentId, actorUserId, { body?, internal? }): Promise<{ comment; mentionedUserIds }>` — 404 missing/deleted, 403 "You can only edit your own comments"; `deleteTaskComment(projectId, taskId, commentId, actor: { id; canManage: boolean }): Promise<void>` — 403 "You can only delete your own comments" unless `canManage`; deletes the comment's mention rows and records `comment_deleted { commentId }`.
- `tasks.ts`: new `createTaskDetailed(project, actorUserId, input): Promise<{ task: TaskDto; mentionedUserIds: string[] }>`; `createTask` keeps its 01A signature and delegates to it. `updateTask` returns `{ task, addedAssigneeIds, mentionedUserIds }` (`mentionedUserIds` is `[]` unless `description` is in the patch). Both call `syncTaskMentions` with `commentId: null` inside their transaction.
- `task-realtime.ts`: `notifyTaskMentioned(params: { task: Pick<TaskDto,'key'|'title'>; projectId; userIds: string[]; actor: { id; name }; excerpt: string }): Promise<void>` — skips the actor; title `"<actor> mentioned you in <KEY-N>"`, body = `mentionsToPlainText(excerpt)` cut to 200 chars, link `/tasks/<KEY-N>`; never throws.
- Notifications: `'task_mention'` in `NotificationType`, `task_mention: 'taskMentions'` in `PREFERENCE_KEY_BY_TYPE`, `taskMentions: true` in defaults and the put whitelist (+ OpenAPI text).

- [ ] **Step 1: Write failing tests.** Integration (org with owner, member, outsider in another org, a second project with `access: restricted`-style non-member if the schema supports it, else outsider only):
  - `a comment mentioning a member returns that id once; saving the same body again returns []`
  - `two concurrent edits adding the same mention return it once in total`
  - `mentioning an outsider is rejected with 400 and stores no comment`
  - `removing a mention deletes its row; internal comments still return mentions`
  - `description mentions are stored with commentId null and notify once`
  - `editing another person's comment is 403; an admin (canManage) may delete it, a member may not`
  - `a deleted comment is hidden from the list and leaves comment_deleted activity`
    Unit (`tests/task-notifications.test.ts`): `notifyTaskMentioned` skips the actor, sends `task_mention` with title `Mara mentioned you in VEER-3`, body `@Ann can you look?` from `'@[Ann](user:u1) can you look?'`, and does not reject when `notifyUser` throws.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): comments with internal flag and mention notifications`

### Task 5: Feedback links, completing linked feedback, external links

**Files:**

- Create: `server/utils/feedback-status.ts`, `server/services/tasks/feedback-links.ts`, `server/services/tasks/links.ts`
- Modify: `server/api/feedback/[id]/status.patch.ts` (use the extracted functions; behaviour unchanged), `server/services/tasks/tasks.ts` (`feedbackId` on create, `feedback` list filter)
- Test: `tests/integration/task-feedback-links.test.ts`, `tests/feedback-status.test.ts`

**Interfaces:**

- `feedback-status.ts`: `allowedFeedbackStatuses(projectId: string): Promise<string[]>` (custom statuses or `SYSTEM_STATUSES`); `changeFeedbackStatus(fb: FeedbackRow, status: string, actor: { id: string; name: string }): Promise<FeedbackRow>` — the update plus every notification side effect currently in `status.patch.ts` (members, subscribers, Discord, emails, linked contacts, marketing hook), only when the status changed; 404 when the post is gone. Option `{ onlyFromCurrent: true }` updates only while the post still has `fb.status` and returns null otherwise; `completeLinkedFeedback` uses it so a double click changes and notifies each post once.
- `feedback-links.ts`: `type LinkedFeedbackDto = { id; title; status; voteCount; productId }`; `listTaskFeedback(taskId)`; `linkTaskFeedback(projectId, taskId, feedbackId, actorUserId, tx?): Promise<boolean>` — 404 "Feedback not found" unless the post is in `projectId`; idempotent; `feedback_linked { feedbackId, title }` only when inserted; `unlinkTaskFeedback(taskId, feedbackId, actorUserId)` (the route already scoped the task to the project) — 404 when not linked; `feedback_unlinked`; `completeLinkedFeedback(projectId, taskId, actor): Promise<LinkedFeedbackDto[]>` (the posts changed) — 400 "This project has no completed status" when `completed` is not allowed.
- `createTask` with `feedbackId` links it in the same transaction (404 rule above).
- `links.ts`: `type TaskLinkDto = { id; kind; url; title; createdByUserId; createdAt }`; `listTaskLinks(taskId)`, `addTaskLink(taskId, actorUserId, { kind?, url, title? })`, `removeTaskLink(taskId, linkId)` (404 when missing). Zod `addTaskLinkSchema` in `task-input.ts` refuses non-http(s) URLs.

- [ ] **Step 1: Write failing tests.** Unit (`tests/feedback-status.test.ts`, mocked db/notifications like other route tests): `changeFeedbackStatus` to the same status sends nothing; to a new status calls `notifyProjectMembers` and `queueDiscordEvent` once. Integration:
  - `linking a post of another project is 404 and stores nothing`
  - `linking twice keeps one row and one feedback_linked activity`
  - `createTask with feedbackId links the post`; `listTasks feedback=<id> returns it`
  - `completeLinkedFeedback sets completed on open linked posts and skips completed ones`
  - `completeLinkedFeedback is 400 when the project's custom statuses have no completed`
  - `unlink writes feedback_unlinked; unlinking a post that is not linked is 404`
  - `addTaskLink rejects javascript: URLs` (unit on the schema) and `removeTaskLink of another task's link is 404`
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**; the status route now calls `allowedFeedbackStatuses` and `changeFeedbackStatus`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tasks): link tasks to feedback and complete linked posts`

### Task 6: Epic routes

**Files (under `server/api/tasks/projects/[projectId]/epics/`):** `index.get.ts`, `index.post.ts` (201), `[epicRef].get.ts`, `[epicRef].patch.ts`, `[epicRef].delete.ts`; test `tests/task-collab-routes.test.ts` (created here, pattern `tests/tasks-routes.test.ts`).

**Interfaces:** `{ success, data: EpicDto | EpicDto[] }`; 404 "Epic not found"; every mutation calls `publishTasksChanged(projectId)`.

- [ ] **Step 1: Write failing route tests:** create returns 201 and publishes; get of a missing ref → 404; delete calls `deleteEpic` with the resolved id and publishes.
- [ ] **Step 2: Run** `yarn vitest run tests/task-collab-routes.test.ts` → FAIL.
- [ ] **Step 3: Implement** with `@openapi` blocks; also document `epicId`, `feedbackId`, `epic`, `feedback` on the existing task create/patch/list routes.
- [ ] **Step 4: Run** `yarn openapi:generate && yarn openapi:check` and the test → PASS.
- [ ] **Step 5: Commit** `feat(tasks): epic API routes`

### Task 7: Comment, feedback, activity and link routes

**Files:**

- Create: `server/utils/task-route.ts` — `loadRouteTask(event, options?): Promise<{ session; project; role; canManage; task: TaskDto }>` (`requireTasksAccess` then `getTask(project.id, taskRef)`, 404 "Task not found").
- Create (under `server/api/tasks/projects/[projectId]/[taskRef]/`): `comments/index.get.ts`, `comments/index.post.ts` (201), `comments/[commentId].patch.ts`, `comments/[commentId].delete.ts`, `feedback/index.get.ts`, `feedback/index.post.ts` (201), `feedback/[feedbackId].delete.ts`, `feedback/complete.post.ts`, `activity.get.ts`, `links/index.get.ts`, `links/index.post.ts` (201), `links/[linkId].delete.ts`
- Modify: `index.post.ts`, `[taskRef]/index.patch.ts` (notify description mentions)
- Test: `tests/task-collab-routes.test.ts`

**Interfaces:** comment create/patch → `notifyTaskMentioned({ userIds: mentionedUserIds, excerpt: body })` after commit; delete passes `{ id: session.user.id, canManage }`; every mutation publishes `tasks.changed`.

- [ ] **Step 1: Write failing route tests:** comment post returns 201, publishes, and notifies only `mentionedUserIds`; comment delete passes `canManage` from `requireTasksAccess`; an unknown `taskRef` → 404 before any service call; `feedback/complete` returns the changed posts and publishes; task patch with a description notifies mentioned ids.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** with `@openapi` blocks; regenerate OpenAPI.
- [ ] **Step 4: Run** the route tests, `yarn openapi:check` → PASS.
- [ ] **Step 5: Commit** `feat(tasks): comment, feedback link, activity and link routes`

### Task 8: Verify 02A

- [ ] **Step 1: Run** `yarn typecheck`, task unit tests, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, the task Postgres integration tests, and `PLAYWRIGHT_FORCE=1 npx playwright test tests/e2e/tasks.spec.ts` (regression only; 02A changes no UI).
- [ ] **Step 2: Commit** fixes: `chore(tasks): format`

---

# Part 02B — UI (next PR, stacked on 02A)

Written against the 02A API above; refine file details when 02B starts.

### Task B1: Epic chip and epic filter

- Modify: `lib/tasks-view.ts` (`TaskFilters.epic: '' | 'none' | <epicId>`, `taskListParams` sends `epic`), `components/tasks/TaskCard.vue` (epic chip, testid `task-card-epic`), `pages/tasks/index.vue` (filter select `tasks-filter-epic`, list column), `pages/tasks/[key].vue` (epic select `task-epic`), `components/tasks/TaskQuickCreateDialog.vue` (epic select).
- Tests: `tests/tasks-view.test.ts` (`?epic=` parsing, unknown values kept as ids, `epic=none`), e2e `create an epic, assign a task to it and filter the board by it`.

### Task B2: Epics pages

- Create: `pages/tasks/epics/index.vue` (list with per-status progress bar, create dialog; testids `epics-page`, `epic-create`, `epic-row-<KEY-En>`, `epic-progress-<KEY-En>`), `pages/tasks/epics/[key].vue` (title/description/status/target date editing, its tasks via `GET ?epic=<id>`; testids `epic-page`, `epic-tasks`). Link from the Tasks page header ("Epics"). Register routes in `nuxt.config.ts` only if `DASHBOARD_PAGE` needs it (pages under `/tasks` already are).
- e2e covered by B1's test (epic page lists the task).

### Task B3: Comment thread, mention picker and chips

- Create: `components/tasks/TaskComments.vue` (list, composer with "Internal" switch `task-comment-internal`, edit/delete own, admins delete any; testids `task-comments`, `task-comment-input`, `task-comment-submit`, `task-comment-<id>`), `components/tasks/TaskMentionTextarea.vue` (textarea that opens a member picker on `@`, filters by typed text, inserts `formatMention`; testids `mention-picker`, `mention-option-<userId>`), `components/tasks/TaskMarkdownText.vue` (renders `mentionSegments` with chips `mention-chip`).
- Modify: `pages/tasks/[key].vue` (description uses the mention textarea; comments + activity below), `components/settings/SettingsNotifications.vue` (`taskMentions`, testid `pref-task-mentions`, after Task assigned).
- e2e: `comment with the internal toggle shows an Internal badge`, `typing @ opens the picker and inserts a mention chip`, `the notification settings show a task mentions toggle`.

### Task B4: Feedback links on both sides

- Modify: `pages/feedback/[id]/index.vue` ("Create task" action when `modules.tasksEnabled`, prefilled title, POST with `feedbackId`; "Tasks" list via `GET /api/tasks/projects/:id?feedback=<id>`; testids `feedback-create-task`, `feedback-linked-tasks`), `pages/tasks/[key].vue` (linked feedback list `task-feedback`, unlink; Done + any linked post not `completed` → prompt `task-complete-feedback` calling `feedback/complete`).
- e2e: `Create task on a feedback post links it and the task page lists the post`, `after Done the prompt marks the linked post completed`.

### Task B5: Activity and links sections

- Create: `components/tasks/TaskActivity.vue` (compact list, one sentence per kind), `components/tasks/TaskLinks.vue` (add/remove URL; testids `task-links`, `task-link-add`).
- e2e: `adding a link shows it under Links and the activity shows the status change`.

### Task B6: Verify 02B

- [ ] Same gates as Task 8 plus the full tasks Playwright spec.
