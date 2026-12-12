# Stage 12F — Task library Implementation Plan

**Goal:** A workspace keeps a library of common tasks (blueprints: title, description, checklist, links, type,
priority) grouped into kits (e.g. "Board revision": schematic review, BOM, production files, upload to the product
folder, EMC pre-scan…). Texts may use the variables `{product}`, `{rev}` and `{folder}`. **New task ▾ From library** on
`/tasks` opens a picker: choose a kit, tick tasks, choose the project and epic, fill the variables, see which ones the
epic already has, and add them all at once in kit order. **Save to library** in the task ⋯ menu turns a task into a
blueprint. The library is managed under Tasks settings → Library. API (OpenAPI, personal keys) and MCP tools.

**Issue:** #261 (covers VEER-59). **Branch:** `agent/TASKS-12F-library`, stacked on Stage 12B
(`agent/TASKS-12B-checklists`, PR #267) for `insertChecklistItems`. **Program:** `README.md` in this folder, outline
12F and user decision 6. **Spec:** the agreed mock (library dialog, kits, variables, "Save to library" menu item).

**Tech stack:** as Stage 11 / 12B (Nuxt 3 / h3, Drizzle + Postgres 17, zod, vitest unit + `tests/integration`,
Playwright at 1280 px and 390 px, Options API, `components/ui` untouched, `vue-draggable-plus` for drag).

**Two PRs** (the stage is over ~3000 lines): **12F-1 server** (schema, services, routes, OpenAPI, MCP, docs, tests) on
`agent/TASKS-12F-library`, base `agent/TASKS-12B-checklists`; **12F-2 UI** on `agent/TASKS-12F-library-ui`, base 12F-1.

---

## Data model

`server/database/schema/tasks.ts`, one migration (`yarn db:generate`):

**`task_blueprint`** — one library task of a workspace.

| Column               | Type                              | Notes                                                      |
| -------------------- | --------------------------------- | ---------------------------------------------------------- |
| `id`                 | text PK                           | UUID                                                       |
| `organization_id`    | text → `organization.id`, cascade | The workspace                                              |
| `title`              | text                              | 1–300 characters (as a task title), may hold variables     |
| `description`        | text, default `''`                | Markdown, up to 50 000; mentions are stored as plain names |
| `type`               | text, default `task`              | `bug` / `story` / `task` (check constraint)                |
| `priority`           | text, default `none`              | Task priorities (check constraint)                         |
| `checklist`          | jsonb `string[]`, default `[]`    | Item texts, ≤ 100 items of ≤ 500 characters (12B's limits) |
| `links`              | jsonb `{ url, title }[]`          | ≤ 20; `url` ≤ 2000 and may hold variables                  |
| `position`           | double precision                  | Order in the library (`positionBetween`)                   |
| `created_by_user_id` | text → `user.id`, set null        | Who may delete it besides owners / admins                  |
| `created_at`         | timestamp                         |                                                            |
| `updated_at`         | timestamp                         |                                                            |

**`task_kit`** — a named, ordered group of blueprints: `id`, `organization_id` (cascade), `name` (1–80, unique per
workspace ignoring case), `description` (≤ 500), `position`, `created_by_user_id`, `created_at`, `updated_at`.

**`task_kit_item`** — `kit_id` (cascade), `blueprint_id` (cascade), `position`; PK `(kit_id, blueprint_id)`. A
blueprint can be in several kits; the item position is the kit order.

**`task.blueprint_id`** → `task_blueprint.id`, on delete set null, partial index where not null. Set on tasks added
from the library and on a task saved to the library (without moving `updatedAt`). It is how the picker knows what an
epic already has.

Limits (`lib/task-library.ts`): 500 blueprints and 50 kits per workspace, 100 blueprints per kit, 100 tasks per add (a whole kit).

**Room for areas (12G):** areas are per project, blueprints per workspace, so 12G adds `task_blueprint.area_name`
(text, matched by name against the target project's areas when adding, ignored when none matches) plus the field in
the editor, picker preview and the `area` on the add result. Nothing in 12F depends on its absence.

## Variables

`lib/task-library.ts` (shared by server and client):

- `LIBRARY_VARIABLES = ['product', 'rev', 'folder']` with labels and hints (`{folder}`: a folder path or URL).
- `variablesIn(text)` / `blueprintVariables(blueprint)` — which of the three a blueprint uses (title, description,
  checklist, links). Unknown `{words}` are plain text.
- `fillVariables(text, values)` — replaces the known placeholders; values are trimmed, ≤ 200 characters.
- Adding requires a non-empty value for every variable the chosen blueprints use (400 `LIBRARY_VARIABLES_MISSING`
  with the names): a task titled "BOM for {product}" is never created.

## Server

`server/services/tasks/library.ts` (workspace library) — every write in one transaction under the workspace's
advisory lock (`task-library:<orgId>`), which serializes positions, caps and kit membership:

- `getLibrary(orgId)` → `{ blueprints: BlueprintDto[], kits: KitDto[] }` (blueprints by position, each with `kitIds`
  and `variables`; kits by position with `blueprintIds` in kit order).
- `createBlueprint`, `updateBlueprint` (partial), `moveBlueprint(afterId | null)`, `deleteBlueprint`.
- `createKit({ name, description, blueprintIds? })`, `updateKit({ name?, description?, blueprintIds? })`
  (`blueprintIds` replaces the members and their order; every id must be a blueprint of the workspace), `moveKit`,
  `deleteKit` (blueprints stay).
- `addStarterKit(orgId, actor)` — creates a neutral "Board revision (example)" kit with eight hardware blueprints that
  use the variables; 409 when a kit of that name exists. Never run automatically.
- Deleting a blueprint or kit: its creator or a workspace owner / admin (403 otherwise). Everything else: any member.

`server/services/tasks/library-add.ts`:

- `existingFromLibrary(projectId, epicId)` → `[{ blueprintId, key, title, status }]`: live tasks of the epic with a
  blueprint. Without an epic nothing counts as existing (a second board revision in the same project is normal).
- `addTasksFromLibrary(project, actor, { blueprintIds, kitId?, epicId?, status?, variables, skipExisting? }, checks)`:
  1. Loads the blueprints (all must be of the project's workspace, else 400); with `kitId` they must all be in that
     kit and are ordered by kit position, otherwise kept in the order sent.
  2. Checks the variables, fills every text.
  3. One transaction: `lockProjectTasks`, `options.guard`, `ensureTaskSettings`, epic check; with `skipExisting`
     (default true) drops blueprints the epic already has; then per blueprint, in order: allocate the number, position
     after the last one in the status column (default `todo`), insert the task with `blueprint_id`, the creator follows,
     activity `created` with `{ source: 'library', kit }`, `insertChecklistItems(tx, id, items, actor, { activity: false })`,
     links. A filled link that is an http(s) URL becomes a task link; any other (a folder path) is appended to the
     description under a `**Links**` list, so nothing is lost and no invalid URL is stored.
  4. After commit: `publishTasksChanged`. No assignees, labels, mentions or notifications.
  - Returns `{ created: TaskDto[], skipped: [{ blueprintId, key }] }`.
  - **Order and dependencies:** 12A (dependencies) is not on this base and no dependency service exists, so the kit
    order is kept as board position (tasks are created and positioned in kit order) and as the order of `created`.
    When 12A lands, it (or 12I) adds "each task needs the previous one" here, in the same transaction; the plan for
    12A / 12I links this section.
- `saveTaskToLibrary(orgId, space, task, actor, { kitId? })` — a blueprint from the task: title, description (mentions
  as plain names), type, priority, checklist texts (all open), links (url, title); appended to the kit when given; sets
  the task's `blueprint_id` (project tasks; not `updatedAt`). A personal task goes to the active workspace's library.

Task DTO (`tasks.ts`): `blueprintId: string | null` (additive).

Routes (session or personal key; workspace = `organizationId` when sent and a member, else the active workspace, via
`requireTasksWorkspace`), each with OpenAPI:

| Route                                                            | Purpose                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------- |
| `GET /api/tasks/library`                                         | Blueprints and kits                                  |
| `POST /api/tasks/library/blueprints`                             | Create (201)                                         |
| `PATCH`/`DELETE /api/tasks/library/blueprints/[blueprintId]`     | Edit / delete                                        |
| `POST /api/tasks/library/blueprints/[blueprintId]/move`          | `{ afterId: string \| null }`                        |
| `POST /api/tasks/library/kits`                                   | Create (201)                                         |
| `PATCH`/`DELETE /api/tasks/library/kits/[kitId]`                 | Edit (name, description, members) / delete           |
| `POST /api/tasks/library/kits/[kitId]/move`                      | `{ afterId: string \| null }`                        |
| `POST /api/tasks/library/starter-kit`                            | Add the example kit (201, 409 when present)          |
| `GET /api/tasks/projects/[projectId]/from-library?epicId=`       | What the epic already has (Tasks access)             |
| `POST /api/tasks/projects/[projectId]/from-library`              | Add tasks (Tasks access; 201 `{ created, skipped }`) |
| `POST /api/tasks/projects/[projectId]/[taskRef]/save-to-library` | Save a task as a blueprint (`personal` allowed), 201 |

MCP (personal key, `server/mcp/tools/library.ts`, thin wrappers over the routes like the import tools):
`library_list` (blueprints and kits with their variables) and `library_add_tasks` (project, kit and / or blueprint
ids, epic, variables; returns created keys and skipped ones). `call_api` reaches every route as well. The OAuth
connection tools are not extended in 12F (they are scoped to a grant's projects and have no library scope yet).
`docs/mcp.md` gets a short recipe.

## UI (12F-2)

- `components/tasks/TaskLibraryDialog.vue` — "Add from library": target project (projects with Tasks on) and epic
  (open epics, or none); kit chips (All, each kit) that tick the kit's tasks; the list of blueprints (kit order when a
  kit is chosen) with checkbox, filled title, `n checks`, and "Already KEY" (disabled) for what the epic has; a preview
  of the focused blueprint (filled title, checklist, links) on wider screens; variable fields for the variables the
  ticked blueprints use, remembered per project / epic in `localStorage`; footer "n tasks · m checklist items" and
  **Add n tasks**. Afterwards a toast with the keys, and the page filters to that epic when one was chosen. Phones: full
  screen, no preview pane. Empty library: explains it and offers "Add starter hardware kit" and "Manage library".
- `/tasks`: **New task** becomes a split button (`▾` → From library…); the views column gets a **Library** entry with
  the blueprint count that opens the dialog (in the phone views sheet too).
- Task ⋯ menu (`TaskDetailPanel`, `TaskFullView`): **Save to library** — saves and toasts "Saved to the library" with
  an "Edit" action that opens Tasks settings → Library at that blueprint.
- Tasks settings → **Library** tab (`TaskLibrarySettings.vue`): Kits (`SettingsSection`: rows with name and count,
  drag to reorder, Edit dialog with name, description and the kit's blueprints in order with add / remove / drag,
  Delete) and Blueprints (rows, drag to reorder, Edit dialog: title, type, priority, description, checklist one item per
  line, links one per line `url title`, variables hint; Delete). "Add starter hardware kit" when the workspace has no
  kit of that name. The tab says the library belongs to the workspace, not the project.

## Decisions made without the user

1. **Library per workspace, editable by every member;** deleting is for the creator and workspace owners / admins.
   Small teams save tasks to the library from the ⋯ menu, so creating must not need an admin.
2. **Only the three variables** `{product}`, `{rev}`, `{folder}` (as specified); other braces stay text. Every
   variable a picked blueprint uses must be filled.
3. **"Already has" only with an epic** (by `task.blueprint_id`, live tasks); without an epic the same blueprint can be
   added again. The server skips existing ones by default too (`skipExisting`), so a double click or a retry adds
   nothing twice.
4. **Order without 12A:** tasks are created and placed in kit order; dependencies are wired when 12A / 12I land.
5. **Non-URL links** (folder paths after filling) go into the description's `**Links**` list instead of being
   refused, since `{folder}` is often a path.
6. **New tasks start in To do** (the mock), changeable per add (`status`).
7. **Save to library keeps mentions as plain names** and marks the task with the new blueprint, so the epic shows it as
   already present.
8. **Starter kit on request only**, neutral texts, named "Board revision (example)".
9. **MCP for personal keys only** in 12F; OAuth connection tools need a scope decision first.
10. **Two stacked PRs** (server, UI), each ready.

## Tests

- Unit `tests/task-library.test.ts`: variables (`variablesIn`, `fillVariables`, missing), input schemas, link split
  (URL vs path), `describeTaskActivity` for `source: 'library'`.
- Integration `tests/integration/task-library.test.ts`: CRUD and limits; kit membership and order; move; delete rights
  (creator / admin / other member); another workspace's blueprint 404; add from a kit in kit order with checklist,
  links and `blueprint_id`; variables missing 400; skip existing in the epic; Save to library from a project task and a
  personal task; starter kit once (409 the second time); routes with a personal key.
- Playwright `tests/e2e/tasks-library.spec.ts` (12F-2): starter kit from settings, From library into an epic, Already
  shown on reopen, Save to library from the panel, at 1280 px and 390 px.

## Gates

`corepack yarn harness:verify`, typecheck, lint, format:check, unit and integration tests, `openapi:check`,
`db:check-migrations`, Playwright specs above plus the tasks specs that touch the header and panel. Review with
`code-review` at high effort (sol-loop is not available here), then ready (not merged).

## Review (built)

No Sol reviewer was available here (Codex CLI not installed), so both PRs were reviewed together with `code-review` at
high effort. Fixed from it:

- Appending a blueprint to a kit (create with `kitIds`, Save to library with `kitId`) now keeps the 100-blueprint cap.
- One add takes up to 100 tasks, so a full kit can always be added.
- Variables are required only for the blueprints that will be created (after skipping what the epic has).
- Save to library keeps a task's existing `blueprint_id` (one added from a kit still counts for that kit).
- Saved descriptions drop task image links (`![name](/api/tasks/images/…)`, served only to people who can open the
  source task) and keep the image name.
- Blueprints, the kit and its order are read inside the add transaction with `for key share` (current content, no
  blocking of edits); Save to library reads the task, checklist and links after locking it.
- `getLibrary` groups kit memberships once (linear).
- The MCP tool reuses `resolveProject` from `universal.ts`.
- Delete buttons in Tasks settings → Library follow `canDeleteAll` from the library answer (the role in that
  workspace), not the active workspace's role.
- The dialog loads epics when a project is picked after it opened with none.
