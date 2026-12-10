# Stage 08 — Tasks labels and GitHub label mapping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Labels on tasks, per project, managed in Tasks settings, shown on cards and the task page, filterable and
savable in views (08A). Then a per-repository mapping between GitHub labels and Tasks labels that syncs both ways on
linked issues, survives renames on GitHub and never touches a label nobody mapped (08B).

**Architecture:** two stacked PRs, split by dependency:

- **08A — Tasks labels** (`agent/TASKS-08A-labels`): `task_label` and `task_label_assignment`, a labels API, the
  Labels tab in Tasks settings, chips on cards and the task page, the label picker on the task page and in
  quick-create, a `labels` filter (any of / none) in `lib/task-views.ts` so views save it, and group by label in the
  list layout. **No GitHub dependency**: it can be built in parallel with Stage 07 and is cut from `main` (or the newest
  merged Tasks branch) when it starts.
- **08B — GitHub label mapping** (`agent/TASKS-08B-github-labels`, stacked on 07C2, see "Changes before building
  08B"): `github_label_mapping`, `task_github_issue.snap_labels`, the mapping section in 07C's Repository settings
  dialog, two-way label sync for linked issues through an `issue_labels` op kind 08B adds, and the
  `label` webhook for renames and deletes. Needs 07B (outbox, worker), 07C (the dialog it lives in) and 08A (labels).

**Tech Stack:** Nuxt 3 server (h3), Drizzle ORM + Postgres 17, zod v4, Nitro scheduled tasks, vitest (unit +
`tests/integration` with a mocked `fetch`), Playwright with the local fake GitHub API (`tests/e2e/helpers/github-app.ts`),
Options API pages and components, `components/ui` (Popover, Command, Badge) untouched.

**Spec:** `design.md` (Statuses, Views, GitHub sync), `stage-04-views.md` (view config and filters), `stage-07-github-sync.md`
(mapping, three-way merge, outbox, reconcile, Repository settings). Base: the code at 07A (`agent/TASKS-07A-sync`) and
the 07B / 07C plans.

## Changes before building 08B (2026-12-09)

- **Base:** 08A is on `main`; 08B stacks on 07C2 (`agent/TASKS-07C2-feedback-app`), whose Repository settings dialog
  (`TaskGithubRepoSettings.vue`) gets the Labels section.
- **`issue_labels` was not reserved by 07B** (the `github_sync_op` kind check has no such kind): 08B adds it to the
  check (migration) and to `SyncOpKind`.
- **The `label` event is not sent by the App yet** (the user is turning it on). Everything works without it: inbound
  label changes on issues come with `issues` `labeled` / `unlabeled` and every read, pushes use node ids, and the
  dialog refreshes stored names whenever it lists the repository's labels (and drops mappings whose label GitHub no
  longer lists, like `label.deleted`). The `label` handler is built and tested with signed fake deliveries.
- **One-way repositories (07C):** labels follow GitHub only; nothing is pushed (no `issue_labels` op).
- **Imports (07C picker and auto-import)** set mapped labels through the shared `createTaskFromIssue`.

## Decisions made while building 08B (2026-12-10)

- **Base:** 07C2 merged, so 08B is cut from `main` (`agent/TASKS-08B-label-mapping`); one migration (`0115`) adds
  `github_label_mapping`, `task_github_issue.snap_labels`, `task_github_issue.labels_in_flight` and the `issue_labels`
  op kind.
- **Its own `issue_labels` op, not part of `issue_push`** (a parallel build, #209, merged labels into the field push
  instead; closed in favour of this one): labels write through GraphQL by node id with their own answer, failures and
  retries, so a refused or rate-limited label write never fails, retries or repeats title, body, state or assignee
  pushes, nor the other way round (the worker still runs one op of a task at a time, so a label push that is running
  delays a field push by that run, not by its backoff); a burst of label changes coalesces into one op; and the label echo marker
  (`labels_in_flight`) and write-back stay separate from `push_in_flight`, so neither op can clear the other's.
- **Echo of a label push:** its own column, `labels_in_flight` (`{ add, remove }` label ids), instead of a key in
  `push_in_flight`, so a field push and a label push never clear each other's marker.
- **Routing labels** are reserved across every connection of the repository in the workspace, and a routing label
  cannot be set to a label mapped on any connection of that repository (`LABEL_MAPPED`), not just its own.
- **Reading a repository's labels** needs the same as reading its issues: reachable, and a private repository's
  sharing confirmed.
- **New issues:** `issue_create` links the issue and queues `issue_push`, whose read merges labels and queues
  `issue_labels`; `issue_labels` itself ends for a pending create.
- **Deleted labels** (webhook, listing, or a node GitHub cannot resolve) drop the mapping and the snapshot entry
  without reading every linked issue; mapping changes do read them (union).
- **Per-task cap (20):** GitHub labels a task has no room for are left off the task and out of the snapshot, so they
  are never removed from GitHub and are tried again on the next read.
- **One-way repositories** merge labels as sets like two-way ones (as assignees do) and push nothing: GitHub's changes
  apply, and a Tasks label that was never on GitHub (one just mapped) stays on the task. This replaces "labels follow
  GitHub only" above.
- **Write-back of a label push** records in the snapshot only what the push sent and GitHub's answer confirms, never
  every label GitHub shows (a label the task has no room for, or a GitHub change whose delivery is still on its way,
  must not read as removed in Veerify).
- **A mapping cannot change while a push of its label is on its way** (409); the push reads the mapping under the
  link's row lock before it marks and sends.
- **Renamed into a reserved name** (a `type:*`, `priority:*` or routing label) on GitHub: the mapping goes, as for a
  deleted label.
- **Reading labels** checks the repository on GitHub before and after the listing (as the issue picker does), so a
  repository that turned private shows nothing without the sharing confirmation.
- **Stored issue state:** `remote_state.labelIds` only when the payload carries every label's id; otherwise the names
  decide (states stored before 08B).

## User decisions this plan follows (2026-12-08)

1. **Tasks labels (08A):** per project; a label has a name and a colour; names are unique per project ignoring case
   (`lower(name)`); managed in Tasks settings → Labels; shown as chips on cards and the task page; a label picker on the
   task page and in quick-create; a `labels` filter (any of / none) in `lib/task-views.ts`, so it is saved in views;
   optional group by label. No GitHub dependency.
2. **GitHub label ↔ Tasks label mapping (08B, after 07B and 08A):** a mapping section in the Repository settings dialog
   (07C) lists the repository's GitHub labels. `type:*`, `priority:*` and the routing label are shown as reserved. Per
   row: "Not mapped" / an existing project label / `Create label "X"` (copies GitHub's colour once). A bulk action "Map
   all by name (create missing)". Nothing is mapped by default.
3. **Two-way for linked issues:**
   - inbound, only mapped labels follow GitHub; the task's other labels stay;
   - outbound, adding or removing a mapped label on a linked task adds or removes that one GitHub label (add / remove
     calls, never a full replace), with a `snap_labels` snapshot in the existing three-way merge;
   - unmapped task labels are never pushed.
4. **Renames and deletes:** the mapping stores GitHub's label id and name, so renames keep working. The App subscribes
   to the `label` event: renamed → the stored name is updated (the Veerify label keeps its own name); deleted → the
   mapping is dropped (the Veerify label stays). Deleting a Veerify label drops its mappings; nothing is deleted on
   GitHub. Colours are only copied when a label is created from a GitHub label.
5. **`issue_labels` op kind:** planned as reserved by 07B; 07B did not add it, so 08B adds it (see "Changes before
   building 08B").

## Decisions (builder's call, recorded here)

### Data (08A)

- **`task_label`** (`server/database/schema/tasks.ts`): `id`, `project_id` (not null, cascade), `name` (1–50
  characters after trimming, inner whitespace collapsed), `color` (`#rrggbb`, lower case), `created_by_user_id` (set
  null), timestamps. Unique index on `(project_id, lower(name))`. At most **200 labels per project** (409
  `LABEL_LIMIT`).
- **`task_label_assignment`**: `task_id` (cascade), `label_id` (cascade), `created_at`; primary key
  `(task_id, label_id)`; index on `label_id` (filters and counts). At most **20 labels per task** (400).
- A label belongs to one project; a task can only carry labels of its own project (checked in the service under the
  task space lock, 400 `UNKNOWN_LABEL`). **Personal tasks have no labels** in 08A (open question 4).
- **Colours:** any `#rrggbb` is stored (GitHub's colours are arbitrary); the UI offers 12 presets that read well in
  light and dark mode. A chip is a coloured dot plus the name in normal text colour, not a filled pill, so any colour
  is legible in both themes without contrast maths.
- **Moving a task to another project** (`transfer.ts`): labels follow **by name** (case-insensitive) to the
  destination's labels; labels the destination does not have are dropped and listed in the move's activity row. To
  personal space: all labels are dropped. Nothing creates labels in the destination.
- **Recurring tasks:** the next occurrence copies the labels (`startNextOccurrence`).
- **Activity:** `labels_changed` with `{ added: string[], removed: string[] }` (names at the time). Renaming or
  deleting a label writes no task activity (it is a settings change).
- **Realtime:** label create / rename / recolour / delete publish `tasks.changed` for the project, so cards and filters
  refresh.

### Who may do what (08A)

- Any project member (anyone who can open the project and use Tasks) **lists** labels and **adds / removes** labels on
  tasks they can edit, and **creates** a label from the picker (`Create label "X"`), so tagging is not blocked on an
  admin.
- **Project admins** rename, recolour and delete labels (Tasks settings → Labels). Members see the Labels tab
  read-only. See open question 3.

### Views (08A)

- New filter field **`labels`** on the `project` scope: `''` (no filter), `none` (tasks without labels) or a
  comma-separated list of label ids meaning **any of**. `lib/task-views.ts` gains a `multi` field option: values are
  split on `,`, trimmed, de-duplicated, sorted (so the same set is the same config and the same URL), at most 20 ids,
  `none` only alone. Stored in `config.filters.labels` like the other filters; URL key `labels`.
- Ids of deleted labels are ignored when querying and dropped when the view is next saved (the server canonicalises
  views against the project's labels on write; `parseViewConfig` stays pure).
- **Group by label** on the project scope, list layout only: a new `group` field for the project scope (`none` |
  `label`, default `none`). A task with several labels is listed under each of them; "No label" comes last; groups are
  ordered by label name. The board keeps its status columns and ignores `group`; the timeline keeps its lanes.
- **All projects and My tasks** get no label filter in 08A (labels are per project; a cross-project filter would have
  to match by name). Open question 5.
- The filter control uses the multi-select pattern the repository picker introduces
  (`agent/TASKS-github-repo-multiselect`) if it has merged by then; otherwise a Popover + Command list with checkboxes
  and a "No label" entry, kept in `components/tasks/TaskLabelFilter.vue`.

### Data (08B)

- **`github_label_mapping`** (`server/database/schema/github.ts`): `id`, `connection_id` (cascade with the
  `github_repo_connection`), `repo_id` (bigint, copied from the connection, for the `label` webhook), `github_label_id`
  (bigint), `github_label_node_id` (text), `github_label_name` (text, the name GitHub last told us), `task_label_id`
  (cascade with `task_label`: deleting a Veerify label drops its mappings), `created_by_user_id` (set null),
  timestamps.
  - Unique `(connection_id, github_label_id)` and unique `(connection_id, task_label_id)`: **one to one per
    connection**, so a push never has to choose between two GitHub labels for one Tasks label.
  - Index `(repo_id, github_label_id)` for the webhook.
  - The service checks `task_label.project_id = connection.project_id` (a label of another project can never be
    mapped).
- **`task_github_issue.snap_labels`** (bigint[], not null, default `{}`): GitHub label ids of **mapped** labels both
  sides agreed on last. `remote_state` (07A's last applied content) gains `labelIds` next to `labels`, so equal
  `updated_at` deliveries compare labels by id too.
- Each connection has its own mapping. A repository used by two projects is mapped separately per project; a linked
  issue uses the mapping of its task's project's connection of that repository.

### Mapping rules (08B)

- **Reserved GitHub labels**, shown in the list but not mappable (400 `LABEL_RESERVED`):
  - `type:*` and `priority:*` (the same match as `typeFromLabels` / `priorityFromLabels`, so `Type: Bug` counts);
  - the routing label of any connection of this repository in the workspace (named "Routing label" for this project's
    own, "Routes issues to another project" for others, without naming the project).
  - Setting a routing label to a name that is mapped in that connection is refused (409 `LABEL_MAPPED`: "Unmap it
    first").
- **Per row:** "Not mapped" (default) / an existing project label / `Create label "X"`. Create copies GitHub's name and
  colour once (`#` + `color`); when a project label with that name already exists (case-insensitive) the row offers
  that label instead of creating one.
- **Map all by name (create missing):** every unmapped, non-reserved GitHub label is mapped to the project label of the
  same name, or a new one with GitHub's colour. Skipped and reported: a project label already mapped to another GitHub
  label of this connection, and anything past the 200-label cap. One transaction; the answer says how many were mapped,
  created and skipped.
- The server never trusts a client's label name, colour or node id: it re-reads the repository's labels from GitHub
  (installation token) when a mapping is written.
- **Mapping or unmapping a label** removes that GitHub label id from `snap_labels` of the connection's links (same
  transaction), then queues an `issue_read` (07B) for each linked, active issue of the connection, paced by the worker
  and the quota guard. With the id gone from the snapshot, the next merge treats the label as new on both sides and
  ends with the **union** (a label on either side ends up on both; nothing is removed). See open question 1.
- Colours are copied only at create. A later colour change on either side is not synced.

### Sync (08B)

- **Merge:** `mergeLabels(local, remote, base)` in `merge.ts`, a set merge like `mergeAssignees`, over GitHub label
  ids, restricted to the connection's **currently mapped** ids:
  - `local` = the task's labels translated through the mapping; `remote` = the issue's labels (by id) that are mapped;
    `base` = `snap_labels` ∩ mapped;
  - adds and removes from each side applied to the base; never a conflict (an add and a remove of the same label cannot
    both come from one base, as with assignees);
  - unmapped GitHub labels are ignored; unmapped task labels are never touched or pushed.
- **Inbound** (07A's `applyIssueState`, every `issues` action that carries labels, the reconcile, imports): the
  remote side of the label merge is applied to the task (add / remove `task_label_assignment` rows), activity
  `labels_changed` with `source: 'github'`. Imports (auto-import, picker, Select all matching) set the task's labels from
  the issue's mapped labels and the snapshot to them.
- **Outbound:** adding or removing a label on a linked task enqueues `issue_labels` in the same transaction **only when
  that label is mapped** for the link's connection. The worker (07B's pattern: issue lock, read task + snapshot,
  release, read the issue with ETag, merge, write, lock again, snapshot from the answer):
  - writes through GraphQL **`addLabelsToLabelable` / `removeLabelsFromLabelable` with the stored label node ids**, not
    the REST endpoints that take names. REST `POST /issues/{n}/labels` creates a missing label from a stale name; the
    node id cannot hit the wrong label and never creates one on GitHub;
  - token: the acting user's, else the installation's (07B's table, "field pushes");
  - a node id GitHub no longer knows (`NOT_FOUND`) means the label was deleted and the `label` delivery was missed: the
    mapping is dropped (as for `label.deleted`), the op completes;
  - only the mapped labels that differ are sent; type / priority labels stay with `issue_push`.
- **`label` webhook** (`HANDLED_EVENTS` gains `label`; same installation checks and repository lock as 07A):
  - `created`: nothing (the dialog lists labels live);
  - `edited` with `changes.name`: `github_label_name` updated on mappings with that `github_label_id` on connections
    of the delivering installation's workspace; the Veerify label keeps its name; `color` changes are ignored;
  - `deleted`: those mappings are deleted and the id removed from `snap_labels`; the Veerify label and its task
    assignments stay.
  - The App's event subscriptions add `label` (`docs/github-app.md`: manifest and setup steps; it needs only the
    Metadata permission every App has, so existing installations are not asked to re-approve, but the App's settings
    must tick the event). Without it, names are refreshed whenever the dialog lists labels, and pushes still work
    because they use node ids.
- **Card badge:** none new. A push error shows through 07B's "Sync pending" with our text.

## Global Constraints

- `createError()` with `createErrorResponse(code, msg)`; `createSuccessResponse(data)`; GitHub outages are 502
  `GITHUB_UNAVAILABLE`; new codes only where a client branches on them (`UNKNOWN_LABEL`, `LABEL_LIMIT`,
  `LABEL_NAME_TAKEN`, `LABEL_RESERVED`, `LABEL_MAPPED`).
- Every route file has an `@openapi` block (tag `[Tasks]` or `[GitHub]`), then `yarn openapi:generate`;
  `yarn openapi:check` passes. Every route works with personal API keys (`requireAuth` and the task access utilities).
- Schema only via `yarn db:generate` (custom SQL only via `yarn db:generate --custom`). Never hand-edit SQL.
- Personal tasks never carry labels and never sync; unmapped labels never leave Veerify; tested at the push boundary.
- No token or GitHub response body in logs, op rows, errors or responses. Label names and descriptions from GitHub are
  untrusted text, rendered as text.
- Options API only, `<Skeleton>` while loading, `components/ui` untouched, `SettingsSection` / `SettingsRow` for
  settings (no nested cards), status colours through `Badge` variants, every UI workflow in Playwright.
- Conventional Commits, each ending with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A task never carries a label of another project, after create, update, move and recurrence → 08A Tasks 1–2.
2. View configs with `labels` are canonical (same set, same config and URL) and survive deleted labels → 08A Task 3.
3. Unmapped labels never reach GitHub, mapped ones are added / removed one by one by node id, and an echo changes
   nothing → 08B Task 3.
4. No label vanishes silently: inbound applies only mapped labels, mapping a label ends in the union, renames on
   GitHub keep the mapping → 08B Tasks 2–4.
5. Reserved labels (type, priority, routing) can never be mapped, and a mapped label can never become a routing
   label → 08B Task 1.

---

# Part 08A — Tasks labels (`agent/TASKS-08A-labels`)

### Task 1: Schema and labels service

**Files:** `server/database/schema/tasks.ts` (`taskLabel`, `taskLabelAssignment`), migration from `yarn db:generate`,
`server/services/tasks/labels.ts` (`listLabels(projectId)`, `createLabel(projectId, actor, { name, color })`,
`updateLabel`, `deleteLabel`, `setTaskLabels(tx, space, taskId, labelIds, actor)`, `labelsByTask(taskIds)`,
`normalizeLabelName`), `lib/task-labels.ts` (`LABEL_COLORS` presets, `LABEL_NAME_MAX = 50`, `isLabelColor`), routes
`server/api/tasks/projects/[projectId]/labels/index.get.ts`, `index.post.ts`, `[labelId].patch.ts`,
`[labelId].delete.ts`; tests `tests/task-labels.test.ts`, `tests/integration/task-labels.test.ts`.

- [ ] Tests: names unique ignoring case and surrounding / doubled spaces (409 `LABEL_NAME_TAKEN`); colours must be
      `#rrggbb`; 200-label cap; members list and create, only project admins rename / recolour / delete; Tasks off →
      403; deleting a label removes it from every task and counts how many; a personal API key can do what its owner
      can.
- [ ] Implement; `yarn openapi:generate`; commit `feat(tasks): labels per project`.

### Task 2: Labels on tasks

**Files:** `server/services/tasks/tasks.ts` (`TaskDto.labels: { id, name, color }[]` sorted by name, loaded in one
query per list; `labelIds` on create and update, or `addLabelIds` / `removeLabelIds` on update so two tabs don't
undo each other), `server/utils/task-input.ts` (`labelIds`: up to 20 ids; not with the deltas),
`server/services/tasks/transfer.ts` (labels by name), `recurrence.ts` (copy), `activity.ts` (`labels_changed`),
`listTasks` (`labels` query: `none` or ids, any of); tests `tests/integration/task-labels.test.ts` (extended),
`tests/integration/tasks.test.ts` (DTO).

- [ ] Tests: create and update with `labelIds` (the full set), or update with `addLabelIds` / `removeLabelIds`,
      store it and record one `labels_changed`; a label of another project or a personal task with labels → 400; more
      than 20 → 400; moving to a project with a label of the same name keeps it, others are dropped and listed in the
      activity; moving to personal drops all; the next occurrence of a recurring task has the labels; `labels=none` and
      `labels=a,b` filter correctly.
- [ ] Implement; commit `feat(tasks): put labels on tasks`.

### Task 3: Views

**Files:** `lib/task-views.ts` (`multi` field option, `labels` filter and `group` (`none` | `label`) on the project
scope), `server/services/tasks/views.ts` (drop unknown label ids on write), `pages/tasks/index.vue` (filter control,
grouped list); tests `tests/task-views.test.ts`, `tests/integration/task-views.test.ts`.

- [ ] Tests: `labels` canonicalises (`b,a,a` → `a,b`; `none,a` → invalid, keeps the base); more than 20 ids invalid;
      `applyViewQuery` with `labels=''` clears a view's filter; a saved view keeps its labels and loses a deleted one on
      the next save; `group=label` only for the list layout; existing saved views without `labels` / `group` load
      unchanged.
- [ ] Implement; commit `feat(tasks): filter and group by label, saved in views`.

### Task 4: UI

**Files:** `components/tasks/TaskLabelChip.vue`, `TaskLabelPicker.vue` (Popover + Command: search, checkboxes, `Create
label "X"` for members, keyboard), `TaskLabelFilter.vue`, `TaskLabelsSettings.vue` (Labels tab: one `SettingsSection`,
a `SettingsRow` per label with chip, task count, rename / colour / delete for admins, "New label"),
`components/tasks/TaskCard.vue` (up to three chips, then `+N`), `TaskMeta.vue` (labels row with the picker),
`TaskQuickCreateDialog.vue` (Labels button), `TaskGroupedList.vue` (label groups), `pages/tasks/settings.vue` (moves to
`SettingsTabs`: General, Labels, GitHub; `?tab=`); tests `tests/e2e/tasks-labels.spec.ts`.

- [ ] Playwright: an admin creates two labels in Tasks settings → Labels; a member adds one on the task page and creates
      a third from the picker; quick-create with a label; the card shows the chips; filtering by a label and saving the
      view keeps the filter after reload; "No label" filter; group by label in the list shows a task with two labels
      twice; deleting a label removes its chips; a member sees the Labels tab read-only.
- [ ] Gates: `yarn typecheck`, `yarn lint`, `yarn format:check`, `yarn openapi:check`, `yarn harness:docs`, unit and
      tasks integration tests, `tests/e2e/tasks*.spec.ts` with `--workers=2`.

# Part 08B — GitHub label mapping (`agent/TASKS-08B-github-labels`)

### Task 1: Schema, mapping service and routes

**Files:** `server/database/schema/github.ts` (`githubLabelMapping`, `taskGithubIssue.snapLabels`,
`GithubIssueState.labelIds`), migration, `server/services/github/labels.ts` (`listRepositoryLabels(config, connection)`
paged with ETag, `reservedReason(label, connections)`, `setMapping`, `mapAllByName`, `dropMappingsForGithubLabel`),
`server/services/github/repos.ts` (routing label refused when mapped), routes
`server/api/tasks/projects/[projectId]/github/connections/[connectionId]/labels.get.ts` (GitHub labels with reserved
reason and mapping; members), `…/label-mappings/[githubLabelId].put.ts` (`{ target: 'none' | 'create' | { labelId } }`;
project admins), `…/label-mappings/map-all.post.ts`; tests `tests/integration/github-label-mapping.test.ts`.

- [ ] Tests: type, priority and routing labels come back reserved and cannot be mapped; a routing label cannot be set to
      a mapped name; create copies name and colour and reuses an existing label of the same name; one to one per
      connection; map-all maps, creates and reports skips; a label of another project is refused; members read, only
      project admins write; GitHub down → 502 and nothing changes; mapping changes clear the id from `snap_labels` and
      queue `issue_read` for linked issues.
- [ ] Implement; `yarn openapi:generate`; commit `feat(github): map GitHub labels to Tasks labels per repository`.

### Task 2: Inbound labels and the `label` webhook

**Files:** `server/services/github/merge.ts` (`mergeLabels`), `mapping.ts` (`issueLabelRefs`: id, node id, name),
`sync-inbound.ts` (labels in `applyIssueState` and imports), `webhooks.ts` (`label` in `HANDLED_EVENTS`,
`applyLabelEvent`), `docs/github-app.md` (subscribe to `label`); tests `tests/github-merge.test.ts` (extended),
`tests/integration/github-sync-inbound.test.ts` (extended), `tests/integration/github-label-webhook.test.ts`.

- [ ] Tests: `mergeLabels` cases (only remote, only local, both, unmapped ignored, a newly mapped label ends in the
      union); `labeled` / `unlabeled` of a mapped label changes the task with `source: github` activity; an unmapped
      label changes nothing; the task's unmapped labels stay; an import sets mapped labels; `label.edited` renames the
      stored name only; `label.deleted` drops the mapping and keeps the Veerify label; a delivery from another
      workspace's installation changes nothing.
- [ ] Implement; commit `feat(github): mapped GitHub labels flow into tasks`.

### Task 3: Outbound labels

**Files:** `server/services/github/sync-outbound.ts` (`pushIssueLabels` for `issue_labels`), `graphql.ts`
(`addLabelsToLabelable`, `removeLabelsFromLabelable`), `server/services/tasks/labels.ts` (enqueue on mapped changes of
linked tasks); tests `tests/integration/github-sync-outbound.test.ts` (extended).

- [ ] Tests: adding a mapped label sends one add with its node id and sets the snapshot from the answer; removing sends
      one remove; an unmapped label enqueues nothing; a burst of changes is one op; the echo `labeled` delivery changes
      nothing and records no activity; a `NOT_FOUND` node drops the mapping without retrying; the acting user's token is
      used when present.
- [ ] Implement; commit `feat(github): mapped task labels reach the issue`.

### Task 4: Mapping UI

**Files:** `components/tasks/TaskGithubLabelMapping.vue` (inside 07C's `TaskGithubRepoSettings.vue`, above the routing
label section and visually separate from it: a `SettingsSection` "Labels" with one row per GitHub label: GitHub's
colour dot and name, a select "Not mapped" / project labels / `Create label "X"`, reserved rows disabled with their
reason; "Map all by name (create missing)" with a confirmation that lists what will be created); tests
`tests/e2e/tasks-github-labels.spec.ts`.

- [ ] Playwright (fake GitHub + signed webhooks): an admin maps `bug` by creating a label and maps `frontend` to an
      existing one; adding `bug` on GitHub to a linked issue shows the chip on the card; adding `frontend` on the task
      page adds it on the fake issue; an unmapped task label never appears there; renaming `bug` on GitHub keeps the
      mapping (the dialog shows the new GitHub name, the chip keeps its name); "Map all by name" maps the rest;
      `type:bug` is shown reserved.
- [ ] Gates as in 08A plus `tests/e2e/tasks-github*.spec.ts`.

## Open questions (recommendations)

1. **Existing linked issues when a label is mapped: union or GitHub wins?** Recommended: **union** (above). Nothing is
   removed on either side; a Veerify-only label is added on GitHub and a GitHub-only one on the task. "GitHub wins"
   would remove labels people put on tasks, which design.md's "nobody stops trusting the tool because an edit vanished"
   rules out. The cost is a burst of label adds on GitHub after a mapping, paced by the worker.
2. **May a GitHub label set the task type (as itsaplan's "type target")?** Recommended: **not in 08B**. Type stays on
   `type:*` labels (Stage 07 decision 5), which are reserved here, so type has one source and one push path. Many
   repositories use GitHub's default `bug` / `enhancement` labels; if that comes up, add a per-connection "Type from
   label" choice later (one GitHub label per type, pushed by `issue_push`), not a mapping target.
3. **Who creates and edits labels?** Recommended as planned: members create from the picker, project admins rename,
   recolour and delete. The alternative (admins only) blocks tagging on an admin; members editing would let anyone
   rename a label the whole project uses.
4. **Labels on personal tasks?** Recommended: **no** in 08A. Personal space has no settings page to manage them, and
   moving to a project would drop them anyway. Add a personal label set later if asked.
5. **Label filter on All projects and My tasks?** Recommended: **later**, matching by name across projects (`labels`
   values would be names there, not ids). 08A keeps it to the project page, where ids are unambiguous.
6. **A Canceled status for "closed as not planned"?** Recommended: **not now**. Stage 07 maps every close to Done and
   decided not to mirror more statuses; a sixth status touches board columns, views, Done retention, recurrence,
   feedback completion and the reconcile. A cheaper middle step: show a small "Not planned" marker on Done tasks whose
   link's `snap_state_reason` is `not_planned` (07B / 07C, display only). Revisit together with the later PR-linking
   stage (itsaplan maps not planned to canceled).
7. **Colour sync after create?** Decided: no (user decision 4). Listed so nobody adds it by accident.
