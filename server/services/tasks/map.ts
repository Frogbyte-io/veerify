import { aliasedTable, and, count, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskDependency } from '~/server/database/schema/tasks'
import type { EffectiveArea } from '~/lib/task-areas'
import type { TaskReadiness } from '~/lib/task-dependencies'
import type { TaskStatus } from '~/lib/tasks'
import { areasOfTasks, listAreas, type TaskAreaDto } from './areas'
import { listEpics, type EpicDto } from './epics'
import { projectTaskDtos } from './tasks'

/**
 * Read models of the Map layout (Stage 12G). The server says what is there; the client lays it out
 * (`lib/task-map.ts`). The map shows the whole project: the Tasks page's other filters do not apply.
 */

/** Tasks an epic map shows at most (its own and its child epics'). */
export const EPIC_MAP_TASK_LIMIT = 300

export type ProjectMapDto = {
  areas: TaskAreaDto[]
  /** Open epics (closed ones stay on the epics page), with their counts, area, parent and children. */
  epics: EpicDto[]
  /** Suggested order: some live task of epic `to` needs a live task of epic `from`; `count` such links. */
  edges: { from: string; to: string; count: number }[]
  /** Open tasks without an epic, per area (`areaId` null: no area). */
  loose: { areaId: string | null; open: number }[]
}

export type MapNode = {
  id: string
  key: string
  title: string
  status: TaskStatus
  readiness: TaskReadiness
  projectId: string | null
  epicId: string | null
  area: EffectiveArea | null
  assignees: { id: string; name: string; image: string | null }[]
}

export type EpicMapDto = {
  epic: EpicDto
  areas: TaskAreaDto[]
  /** Live tasks of the epic and its child epics, every status, by number. */
  tasks: MapNode[]
  /** Linked tasks outside the epic that the viewer can open. */
  external: MapNode[]
  /** `from` must be done before `to` (`to` needs `from`); both ends are in `tasks` or `external`. */
  edges: { from: string; to: string }[]
  /** More tasks than `EPIC_MAP_TASK_LIMIT`: the rest are not shown. */
  truncated: boolean
}

export async function projectMap(projectId: string): Promise<ProjectMapDto> {
  const needing = aliasedTable(task, 'needing')
  const needed = aliasedTable(task, 'needed')
  const [areas, epics, edgeRows, looseRows] = await Promise.all([
    listAreas(projectId),
    listEpics(projectId, { status: 'open' }),
    db
      .select({ from: needed.epicId, to: needing.epicId, value: count() })
      .from(taskDependency)
      .innerJoin(needing, eq(needing.id, taskDependency.taskId))
      .innerJoin(needed, eq(needed.id, taskDependency.needsTaskId))
      .where(
        and(
          eq(needing.projectId, projectId),
          eq(needed.projectId, projectId),
          isNull(needing.deletedAt),
          isNull(needed.deletedAt),
          isNotNull(needing.epicId),
          isNotNull(needed.epicId),
          sql`${needing.epicId} <> ${needed.epicId}`
        )
      )
      .groupBy(needed.epicId, needing.epicId),
    db
      .select({ areaId: task.areaId, value: count() })
      .from(task)
      .where(and(eq(task.projectId, projectId), isNull(task.deletedAt), isNull(task.epicId), ne(task.status, 'done')))
      .groupBy(task.areaId),
  ])
  const shown = new Set(epics.map((item) => item.id))
  const known = new Set(areas.map((area) => area.id))
  // A task's own area always belongs to its project; an id read just before the area was deleted counts as none.
  const loose = new Map<string | null, number>()
  for (const row of looseRows) {
    const areaId = row.areaId && known.has(row.areaId) ? row.areaId : null
    loose.set(areaId, (loose.get(areaId) ?? 0) + Number(row.value))
  }
  return {
    areas,
    epics,
    edges: edgeRows
      .filter((row) => row.from && row.to && shown.has(row.from) && shown.has(row.to))
      .map((row) => ({ from: row.from!, to: row.to!, count: Number(row.value) })),
    loose: [...loose.entries()].map(([areaId, open]) => ({ areaId, open })),
  }
}

/** The epic map of `epic` (already read and access-checked by the route) for `viewerUserId`. */
export async function epicMap(projectId: string, epic: EpicDto, viewerUserId: string): Promise<EpicMapDto> {
  const epicIds = [epic.id, ...epic.children.map((child) => child.id)]
  const [areas, dtos] = await Promise.all([
    listAreas(projectId),
    projectTaskDtos(projectId, inArray(task.epicId, epicIds), viewerUserId, EPIC_MAP_TASK_LIMIT + 1),
  ])
  const truncated = dtos.length > EPIC_MAP_TASK_LIMIT
  const shown = dtos.slice(0, EPIC_MAP_TASK_LIMIT)
  const inside = new Set(shown.map((item) => item.id))

  const edges = new Map<string, { from: string; to: string }>()
  const outside = new Map<string, MapNode>()
  const addEdge = (from: string, to: string) => edges.set(`${from}>${to}`, { from, to })
  for (const item of shown) {
    // `needs` / `unlocks` hold only tasks the viewer can open (12A), so external nodes never leak other projects.
    for (const ref of item.needs) {
      addEdge(ref.id, item.id)
      if (!inside.has(ref.id)) outside.set(ref.id, { ...ref, epicId: null, area: null, assignees: [] })
    }
    for (const ref of item.unlocks) {
      addEdge(item.id, ref.id)
      if (!inside.has(ref.id)) outside.set(ref.id, { ...ref, epicId: null, area: null, assignees: [] })
    }
  }
  // External nodes' epic and area, in one read (a few queries for their areas). A task of this epic cut off by the
  // limit is not external: it is left out, with its links.
  if (outside.size) {
    const rows = await db
      .select({ id: task.id, projectId: task.projectId, areaId: task.areaId, epicId: task.epicId })
      .from(task)
      .where(inArray(task.id, [...outside.keys()]))
    const areaOf = await areasOfTasks(rows)
    for (const row of rows) {
      if (row.epicId && epicIds.includes(row.epicId)) {
        outside.delete(row.id)
        continue
      }
      const node = outside.get(row.id)!
      node.epicId = row.epicId
      node.area = areaOf.get(row.id) ?? null
    }
  }
  return {
    epic,
    areas,
    tasks: shown.map((item) => ({
      id: item.id,
      key: item.key,
      title: item.title,
      status: item.status,
      readiness: item.readiness,
      projectId: item.projectId,
      epicId: item.epicId,
      area: item.area,
      assignees: item.assignees,
    })),
    external: [...outside.values()],
    // A link to a task cut off by the limit has no node to point at.
    edges: [...edges.values()].filter(
      (edge) => (inside.has(edge.from) || outside.has(edge.from)) && (inside.has(edge.to) || outside.has(edge.to))
    ),
    truncated,
  }
}
