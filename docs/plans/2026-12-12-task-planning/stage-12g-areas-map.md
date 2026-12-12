# Stage 12G — Areas, nested epics and the Map layout Implementation Plan

**Goal:** a project has **areas** (Hardware, Firmware, Software, Mechanical, Ops… editable). An epic has an area and an
optional **parent epic** (one level); a task takes its area from its epic (or the epic's parent) unless it has its own.
Area is a filter chip, a Group by option and a task panel field. **Map** is the fifth layout of `/tasks`: the project
map shows epics in area lanes with progress and a suggested order; an epic map shows its tasks connected by dependency
arrows, with a "Not connected yet" tray, and dropping one task on another adds a dependency.

**Issue:** #262. **Program plan:** `README.md` in this folder (decision 9, outline 12G). **Spec:** the agreed mock
(`AREAS`, `area()`, `projectMap()`, `epicMap()`, `lanesHtml()`, `nodeHtml()`, `allDeps()`, `mapView()`, the Area field
of the task sheet and the Area group). **Base:** Stage 12A (dependencies: `needs`, `unlocks`, `readiness`).

**Architecture:** two stacked PRs (the stage is over the ~3000-line limit), both stacked on 12A UI (#275, itself on
#269) until those merge:

- **12G-1 — Server** (`agent/TASKS-12G-areas-map`): schema + migration, the area service, epic area / parent rules,
  effective area on task DTOs, the `area` list filter, map read models, routes + OpenAPI, MCP fields, docs, tests.
- **12G-2 — UI** (`agent/TASKS-12G-areas-map-ui`, stacked on 12G-1): Areas tab in Tasks settings, Area field in the
  panel, Area chip and Group by area on `/tasks`, parent / child epics on the epic page, the Map layout
  (`TaskMap*.vue`, layout maths in `lib/task-map.ts`), Playwright.

Later stages: 12E's "ready unowned tasks in your areas" reads the effective area; 12C's agent rule reads it (software or
firmware areas); 12I overlays proposed arrows on the map (`proposedEdges` prop) and applies area fixes through the same
services.

---

## Data model (`server/database/schema/tasks.ts`)

### `task_area` (new)

| Column                     | Type                                      | Notes                                                 |
| -------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `id`                       | text PK                                   |                                                       |
| `project_id`               | text, FK → `project.id` on delete cascade |                                                       |
| `name`                     | text                                      | 1–40 characters, unique in the project ignoring case  |
| `color`                    | text                                      | a colour token of `AREA_COLORS` (`lib/task-areas.ts`) |
| `position`                 | double precision                          | lane / group order                                    |
| `created_by_user_id`       | text, FK → `user.id` on delete set null   |                                                       |
| `created_at`, `updated_at` | timestamp                                 |                                                       |

Unique index `(project_id, lower(name))`, check on the colour token list, check on the name length, index
`(project_id, position)`.

### Columns

- `epic.area_id` → `task_area.id` on delete set null.
- `epic.parent_epic_id` → `epic.id` on delete set null; check `parent_epic_id <> id`; index on it.
- `task.area_id` → `task_area.id` on delete set null (the task's own choice, overriding its epic's).

One migration (`yarn db:generate`).

### Colour tokens

`AREA_COLORS = ['orange', 'teal', 'violet', 'green', 'slate', 'pink', 'olive', 'blue', 'red', 'amber']`, drawn from CSS
variables `--area-<token>` in `assets/css/main.css` (light and dark values, as the mock's `--hw`, `--fw`…). Tokens, not
hex: the palette follows the theme and stays readable in both modes.

---

## Rules

### Areas

- Project admins create, rename, recolour, reorder and delete areas (Tasks settings → Areas). Any project member sets
  the area of a task or an epic. Personal tasks have no area (400, like epics).
- At most 30 areas per project (409 `AREA_LIMIT`); names unique ignoring case (409 `AREA_NAME_TAKEN`).
- **Default set on request only:** `POST …/areas/defaults` adds Hardware (orange), Firmware (teal), Software (violet),
  Mechanical (green) and Ops (slate), skipping names the project already has. The settings tab, the panel's Area menu
  and the map offer "Add default areas" while a project has none. Reads never create rows.
- Deleting an area clears it from epics and tasks (FK `set null`); the answer says how many epics and live tasks had it.
- Writes take the project's task space lock (`lockTaskSpaces`), like labels: the cap and the name check hold against
  concurrent writes, and a task or epic write that checks "this area is in the project" (`share` lock on the area row)
  cannot race a delete.

### Effective area

`area(task) = task.area_id ?? epic.area_id ?? parentEpic.area_id` (an epic's own area wins over its parent's).

- Task DTO: `areaId` (the task's own choice, null when inherited) and `area: { id, name, color, inherited: 'epic' |
'parent' | null } | null` (the effective one). One batched query per DTO batch (`areasOfTasks`).
- Epic DTO: `areaId`, `area` (effective: own ?? parent's, with `inherited`), `parentEpicId`, `parent: { id, key, title }
| null`, `children: { id, key, title, status }[]`.

### Nested epics

- One level: a parent must be a top-level epic of the same project; an epic that has children cannot get a parent; no
  self-parent. Refused with 400 `EPIC_NESTING` and a sentence saying which rule. This also rules out cycles.
- Checked under `lockProjectTasks` (the lock epic writes already share), so two concurrent writes cannot build a
  two-level chain.
- Deleting a parent leaves its children top-level (FK `set null`); closing it changes nothing on children.

### Moves (Stage 10 transfer)

Moving a task to another project or to Personal clears its own `area_id`, as it clears the epic (areas belong to a
project). Moves between statuses keep it. Bulk updates may set `areaId` (same project check per item).

### Filter `area`

`GET /api/tasks/list`, `/api/tasks/counts` and the project board list take `area=<area id>` or `area=none`. Areas
belong to projects, so an id matches tasks whose **effective** area has the same name (ignoring case) in any project
in view, like labels (#Stage 08). `none`: tasks with no effective area. View config field `area` (`lib/task-view-config.ts`).

### Group by area (list)

`grouping: 'area'`: one group per area name (ordered by the area's position, then name), "No area" last.

---

## Map read models (`server/services/tasks/map.ts`)

Two reads; the client lays them out (`lib/task-map.ts`, pure and unit tested). The map shows the whole project: the
page's other filters do not apply to it.

### Project map — `GET /api/tasks/projects/[projectId]/map`

```ts
type ProjectMapDto = {
  areas: TaskAreaDto[] // by position
  epics: Array<{
    id
    key
    title
    status: 'open'
    parentEpicId: string | null
    area: EffectiveArea | null
    done: number
    total: number
    open: number // live tasks of the epic itself
  }>
  /** Suggested order: some live task of `to` needs a live task of `from` (from ≠ to, both open epics). */
  edges: Array<{ from: string; to: string; count: number }>
  /** Open tasks without an epic, per effective area (`areaId` null: no area). */
  loose: Array<{ areaId: string | null; open: number }>
}
```

Open epics only (closed ones live on the epics page). One query each for epics, counts, edges and loose counts.

### Epic map — `GET /api/tasks/projects/[projectId]/epics/[epicRef]/map`

```ts
type EpicMapDto = {
  epic: EpicDto
  areas: TaskAreaDto[]
  /** Live tasks of the epic (and of its child epics), every status. */
  tasks: MapNode[]
  /** Linked tasks outside the epic the viewer can open (the "ext" nodes). */
  external: MapNode[]
  /** `from` must be done before `to`; both ends in tasks or external. */
  edges: Array<{ from: string; to: string }>
}
type MapNode = { id; key; title; status; readiness; projectId; epicId; area: EffectiveArea | null; assignees }
```

Built from `toDtos` (so readiness and per-viewer filtering of cross-project links are 12A's) plus one DTO read of the
external tasks. Capped at 300 tasks per epic (more answers `truncated: true`).

### Layout (client, `lib/task-map.ts`)

- Project map: lanes in area order, "No area" last; within a lane, epics in columns by suggested-order depth (longest
  path over `edges`, cycles broken by ignoring back edges), child epics right after their parent; a dashed "No epic
  yet" tile per area with loose tasks. Lane caption `done/total done`.
- Epic map: connected nodes in columns by dependency depth inside area lanes; nodes with no link among the shown nodes
  go to the "Not connected yet" tray. Solid arrows for dependencies (darker while the need is open), status classes
  Ready / In progress / Waiting / Blocked / Done, external nodes dotted.
- **12I hook:** `TaskMapCanvas` takes `proposedEdges: { from, to }[]` and draws them dashed in the primary colour.

---

## Server API

### Service — `server/services/tasks/areas.ts` (new)

`listAreas(projectId)`, `createArea`, `updateArea` (name, color, position), `deleteArea`, `addDefaultAreas`,
`assertProjectArea(tx, projectId, areaId)` (share lock), `areasOfTasks(rows)` (effective areas, batched),
`areaFilterCondition(areaIdOrNone, projectIds)` (SQL on the effective area, by name).

### Routes

| Route                                                     | Who                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------ |
| `GET /api/tasks/projects/[projectId]/areas`               | project members with Tasks on: areas with epic / task counts |
| `POST /api/tasks/projects/[projectId]/areas`              | project admins: `{ name, color? }`                           |
| `POST /api/tasks/projects/[projectId]/areas/defaults`     | project admins: adds the missing defaults                    |
| `PATCH /api/tasks/projects/[projectId]/areas/[areaId]`    | project admins: `{ name?, color?, position? }`               |
| `DELETE /api/tasks/projects/[projectId]/areas/[areaId]`   | project admins                                               |
| `GET /api/tasks/projects/[projectId]/map`                 | project members with Tasks on                                |
| `GET /api/tasks/projects/[projectId]/epics/[epicRef]/map` | project members with Tasks on                                |

Changed: epic create / update take `areaId` and `parentEpicId`; task create / update / bulk take `areaId`; list routes
take `area`. All work with personal keys; writes publish `publishTasksChanged(projectId)`.

Activity: `area_changed` on tasks (`lib/task-activity.ts`), from the snapshot diff like `epic_changed`.

### MCP

- OAuth connection: `get_task` returns `area` (name) and `epic`; `create_task` / `update_task` take `area` (a name of
  the project's areas, any case, or `null` to clear on update); unknown names answer the list of areas.
- Personal-key MCP: task responses come from the API (so `area` is there); area CRUD through `call_api`;
  `set_task_dependencies` (12A) unchanged. `docs/mcp.md`: a short "areas and the map" note.

### OpenAPI

New routes documented, changed bodies and the `area` query parameter; `yarn openapi:generate`.

---

## UI (12G-2)

- **Tasks settings → Areas** (`TaskAreasSettings.vue`, like `TaskLabelsSettings`): list with colour dot, name, epic /
  task counts, up / down to reorder, rename, colour menu, delete with confirmation; "Add default areas" when empty;
  members see the list read-only.
- **Task panel / full view:** Area field after Epic (`TaskAreaField` in `TaskDetailFields`): dot + name, "· from epic"
  when inherited; menu: the project's areas, "Use the epic's area" (clears the override) and, with no areas, a link to
  add them. Pane part `area` (can be hidden like the others).
- **Rows and cards:** none in this stage (the mock shows the area only as a group, lane and field).
- **/tasks:** Area filter chip (one project or several; options by name), Group by Area in the list.
- **Epic page:** Area and Parent epic selects in the form; "Child epics" list; parent shown as a link.
- **Map layout** (fifth in the switch, `lucide:map`): without one project, a picker of projects. Project map
  (`TaskMapProject`) → click an epic → epic map (`TaskMapEpic`, `?mapEpic=<key>` in the URL, not a view key), breadcrumb
  back. Click a node opens the task panel (`?task=`). Desktop: drag a node onto another: "B needs A" through 12A's
  route, refusals (cycle) as a toast, success toast with Undo. Phones: the canvas scrolls sideways, no drag; the tray
  says "Open a task and use Needs… to connect it".
- Playwright `tests/e2e/tasks-map.spec.ts` (desktop 1280 + phone 390): areas from defaults, area on an epic inherited
  by its task (panel shows "from epic"), Group by area, project map lanes and the suggested arrow, epic map with arrow
  and tray, drag-to-link on desktop, horizontal scroll on phones.

---

## Tests

- Unit: `lib/task-areas.ts` (names, colours, defaults), `lib/task-map.ts` (depths, cycles ignored, lanes, tray, child
  epics after parents), view config (`area` field, `map` layout, `area` grouping), grouping by area.
- Integration (`tests/integration/task-areas.test.ts`): CRUD, caps and names, defaults skip existing names, delete
  clears epics and tasks, effective area (own / epic / parent), filter by id across projects by name and `none`,
  nesting rules (self, grandchild, parent with children, other project), transfer clears, personal refused, map reads
  (counts, edges, loose, epic map edges / external / hidden cross-project), access (members read, admins write).
- Route unit tests with personal keys for the new routes; MCP connection tools (`area` in and out).

---

## Decisions made without the user

1. **Default areas only on request** ("Add default areas"), never on first read: GET stays side-effect free and a
   project that does not want areas has none. Offered wherever areas are empty (settings, Area menu, map).
2. **Colours are tokens**, not hex (`AREA_COLORS`, CSS variables with light and dark values), so lanes and dots follow
   the theme.
3. **Areas are managed by project admins**; any member sets a task's or epic's area. 30 areas per project.
4. **One level of nesting is enforced** (a parent is top-level; an epic with children cannot get a parent), which also
   makes cycles impossible. Deleting a parent leaves the children top-level.
5. **An epic's own area wins over its parent's**; the task's own area wins over both.
6. **The `area` filter matches by name across projects** (like labels), so default areas line up across projects. The
   chosen area may belong to a project no longer in view (the filter is kept when the project filter changes): only
   its name is used, and only tasks in view match.
7. **Moving a task to another project clears its own area** (as it clears the epic); no matching by name.
8. **The map shows the whole project** (other filters do not apply) and **open epics only**.
9. **Drag A onto B means "B needs A"** (arrows run from what comes first to what it unlocks); Undo removes it.
10. **The epic map includes child epics' tasks** and the linked tasks outside the epic the viewer can open.
11. **The selected epic of the map is `?mapEpic=` in the URL**, not part of saved views.
12. **Areas are not synced to GitHub** (no label mapping in this stage).
13. **Area counts are opt-in** (`GET …/areas?counts=1`, used by the settings tab): every panel open and map read lists
    areas, and counting scans the project's tasks.
14. **A recurring task's next occurrence keeps the task's own area**, like its epic and labels.
15. **The Map is not inside the list's loading and error states**: it loads its own data, so a list error never hides
    it. Follow-ups (lighter epic map read, one shared loader for per-project lists): #283.
16. **Map nodes are sized to their content, within bounds** (fixes after the combined screenshots): one size per map,
    as wide as the longest title needs for two lines (168–236 px) and as tall as two title lines (or one, when every
    title fits on one with a margin), the meta line and, on epic tiles, the bar (`mapNodeSize`, `lib/task-map.ts`).
    Keys and counts never wrap; titles clamp with an ellipsis and show in full on hover. One size keeps the columns,
    lanes and arrows regular.
17. **The map scrolls both ways inside its box** (height up to the window less the page header), lane names stay
    pinned at the left edge while it scrolls sideways, an edge shade shows there is more to the right or below, and
    desktop gets small ‹ › buttons (phones swipe). Under 560 px the lane gutter shrinks from 140 to 100 px.
18. **Nested epics in lists follow their parent, indented** (`nestEpics`, `lib/task-epic-tree.ts`); a child whose
    parent is not in the list (closed, cut off) stays in place with "in <parent>". The Tasks page side column's Epics
    list (12E's `TaskProjectNav`, on a branch beside this one) should use the same helper when the stages are combined.
19. **One loader for per-project lists** (`lib/task-scoped-lists.ts`, #283): `/tasks` and `tasksPageMixin` keep
    people / members, labels, epics and areas in the same fields (`…For`, `…Request`, `…Loading`, `…Error`); `/tasks`
    caches per key and cancels on a workspace switch, the mixin re-reads on request (realtime refreshes) and clears
    epics, labels and areas when the project changes (areas were not cleared before).
20. **The epic map read is slim** (#283): a narrow task select plus `dependencyInfoOfTasks`, `areasOfTasks` and one
    assignee query, instead of full task DTOs.
