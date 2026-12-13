/**
 * Tasks from the library (Stage 12F): adding blueprints to a project (and epic) with their checklists and links, in
 * kit order, and saving a task back to the library as a blueprint.
 *
 * Order and dependencies (#287): tasks are created and placed in the order given, and a kit's tasks are chained in
 * the same transaction: each one needs the kit's previous task (the one just added, or the epic's existing task of
 * that blueprint). Areas (#287): a blueprint's `areaName` becomes the task's area when the project has an area of
 * that name and the epic does not give it already.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  task,
  taskBlueprint,
  taskChecklistItem,
  taskDependency,
  taskKit,
  taskKitItem,
  taskLink,
  epic as epicTable,
} from '~/server/database/schema/tasks'
import { areaNameKey } from '~/lib/task-areas'
import { mentionsToPlainText } from '~/lib/task-mentions'
import {
  descriptionWithLinks,
  fillVariables,
  LIBRARY_ADD_MAX,
  LIBRARY_LINKS_MAX,
  missingVariables,
  variablesOf,
  splitFilledLinks,
  type LibraryVariableValues,
  type TaskBlueprintDto,
} from '~/lib/task-library'
import {
  formatTaskKey,
  positionBetween,
  TASK_DESCRIPTION_MAX,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { AddFromLibraryInput } from '~/server/utils/task-library-input'
import { recordTaskActivity } from './activity'
import { insertChecklistItems } from './checklist'
import { allocateTaskNumber, lockProjectTasks, type TaskWriteChecks, type Tx } from './counter'
import { isProjectEpic } from './epics'
import { addTaskFollowers } from './followers'
import {
  blueprintNotFound,
  blueprintToDto,
  createBlueprint,
  kitNotFound,
  LibraryErrorCode,
  lockLibrary,
} from './library'
import { areasOfEpics, areasOfTasks, listAreaRows } from './areas'
import { ensureTaskSettings } from './settings'
import { completedAtFor, lastPosition, taskRowsToDtos, type TaskDto } from './tasks'
import { lockLiveTask, type SpaceRef, toSpace } from './space'

function badRequest(message: string, code: string = ErrorCode.VALIDATION_ERROR, details?: unknown): never {
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(code, message, details),
  })
}

export type ExistingFromLibrary = {
  blueprintId: string
  taskId: string
  key: string
  title: string
  status: TaskStatus
}

/**
 * Live tasks of the epic that came from (or were saved as) a blueprint: what the epic already has. Without an epic
 * nothing counts as existing (adding a kit twice to the same project is normal, e.g. for two revisions).
 */
export async function existingFromLibrary(
  project: { id: string },
  key: string,
  epicId: string | null | undefined,
  executor: Pick<typeof db, 'select'> = db
): Promise<ExistingFromLibrary[]> {
  if (!epicId) return []
  const rows = await executor
    .select({ id: task.id, blueprintId: task.blueprintId, number: task.number, title: task.title, status: task.status })
    .from(task)
    .where(
      and(eq(task.projectId, project.id), eq(task.epicId, epicId), isNotNull(task.blueprintId), isNull(task.deletedAt))
    )
    .orderBy(task.number)
  return rows.map((row) => ({
    blueprintId: row.blueprintId!,
    taskId: row.id,
    key: formatTaskKey(key, row.number),
    title: row.title,
    status: row.status as TaskStatus,
  }))
}

export type AddFromLibraryResult = {
  created: TaskDto[]
  /** Blueprints the epic already had a task of (with `skipExisting`). */
  skipped: { blueprintId: string; key: string }[]
}

/**
 * The blueprints to add, in order: the kit's order with `kitId` (all of it without `blueprintIds`), else as sent.
 * Reads inside the caller's transaction, key-share locking the kit's items.
 */
async function orderedBlueprintIds(
  tx: Tx,
  organizationId: string,
  input: AddFromLibraryInput
): Promise<{ ids: string[]; kitName: string | null }> {
  if (!input.kitId) return { ids: input.blueprintIds ?? [], kitName: null }
  const [kit] = await tx
    .select({ id: taskKit.id, name: taskKit.name })
    .from(taskKit)
    .where(and(eq(taskKit.id, input.kitId), eq(taskKit.organizationId, organizationId)))
    .for('key share')
  if (!kit) kitNotFound()
  const items = await tx
    .select({ blueprintId: taskKitItem.blueprintId })
    .from(taskKitItem)
    .where(eq(taskKitItem.kitId, input.kitId))
    .orderBy(asc(taskKitItem.position))
  const inKit = items.map((item) => item.blueprintId)
  if (!input.blueprintIds) return { ids: inKit, kitName: kit.name }
  const wanted = new Set(input.blueprintIds)
  if (input.blueprintIds.some((id) => !inKit.includes(id))) badRequest('A picked blueprint is not in this kit')
  return { ids: inKit.filter((id) => wanted.has(id)), kitName: kit.name }
}

/**
 * Adds blueprints to a project as tasks (into `epicId` when given), each with its filled checklist and links, in one
 * transaction and in order. Every variable the blueprints to create use needs a value (400
 * `LIBRARY_VARIABLES_MISSING`); blueprints the epic already has are skipped first.
 */
export async function addTasksFromLibrary(
  project: { id: string; organizationId: string; name: string },
  actorUserId: string,
  input: AddFromLibraryInput,
  options: TaskWriteChecks = {}
): Promise<AddFromLibraryResult> {
  const values: LibraryVariableValues = input.variables ?? {}
  const status = input.status ?? 'todo'
  const space = { kind: 'project' as const, projectId: project.id }
  let settings = options.guard ? null : await ensureTaskSettings(project)

  const { inserted, skipped } = await db.transaction(async (tx) => {
    await lockProjectTasks(tx, project.id)
    await options.guard?.(tx)
    settings ??= await ensureTaskSettings(project, tx)
    const { ids, kitName } = await orderedBlueprintIds(tx, project.organizationId, input)
    if (!ids.length) badRequest('This kit has no blueprints')
    if (ids.length > LIBRARY_ADD_MAX) badRequest(`Add up to ${LIBRARY_ADD_MAX} tasks at once`)
    // Read and key-share locked here: what is copied is what is current, and a blueprint cannot be deleted before
    // the tasks that reference it commit (edits are not blocked).
    const rows = await tx
      .select()
      .from(taskBlueprint)
      .where(and(eq(taskBlueprint.organizationId, project.organizationId), inArray(taskBlueprint.id, ids)))
      .for('key share')
    const byId = new Map(rows.map((row) => [row.id, blueprintToDto(row)]))
    if (byId.size !== ids.length) blueprintNotFound()
    const blueprints = ids.map((id) => byId.get(id)!)
    if (input.epicId && !(await isProjectEpic(project.id, input.epicId, tx))) {
      badRequest('Epic not found in this project')
    }
    const existing =
      input.skipExisting === false ? [] : await existingFromLibrary(project, settings.key, input.epicId, tx)
    const have = new Map(existing.map((item) => [item.blueprintId, item.key]))
    const skipped = blueprints
      .filter((blueprint) => have.has(blueprint.id))
      .map((blueprint) => ({ blueprintId: blueprint.id, key: have.get(blueprint.id)! }))
    const toCreate = blueprints.filter((blueprint) => !have.has(blueprint.id))

    const missing = missingVariables(variablesOf(toCreate), values)
    if (missing.length) {
      badRequest(`Fill in ${missing.map((name) => `{${name}}`).join(', ')}`, LibraryErrorCode.VARIABLES_MISSING, {
        missing,
      })
    }

    // Areas by name (the library is the workspace's, areas are the project's); the epic's own area is not repeated
    // on its tasks, so they keep following the epic.
    const areaIds = await areaIdsByName(tx, project.id, input.epicId ?? null)
    const areaFor = (blueprint: TaskBlueprintDto) => {
      const id = blueprint.areaName ? areaIds.byName.get(areaNameKey(blueprint.areaName)) : undefined
      return id && id !== areaIds.epicAreaId ? id : null
    }
    const existingTask = new Map(existing.map((item) => [item.blueprintId, item.taskId]))
    // With a kit, each task needs the kit's previous one: the task just added, or the epic's existing one.
    let previousTaskId: string | null = null

    let position = await lastPosition(tx, space, status)
    const inserted = []
    for (const blueprint of blueprints) {
      if (have.has(blueprint.id)) {
        previousTaskId = existingTask.get(blueprint.id) ?? null
        continue
      }
      const filled = fillBlueprint(blueprint, values)
      position = positionBetween(position, null)
      const [row] = await tx
        .insert(task)
        .values({
          id: randomUUID(),
          projectId: project.id,
          number: await allocateTaskNumber(tx, project.id),
          type: blueprint.type,
          status,
          priority: blueprint.priority,
          epicId: input.epicId ?? null,
          areaId: areaFor(blueprint),
          title: filled.title,
          description: filled.description,
          position,
          blueprintId: blueprint.id,
          createdByUserId: actorUserId,
          completedAt: completedAtFor(status, null),
        })
        .returning()
      await addTaskFollowers(tx, row!.id, [actorUserId])
      await recordTaskActivity(tx, row!.id, actorUserId, [
        { kind: 'created', data: { source: 'library', ...(kitName ? { kit: kitName } : {}) } },
      ])
      if (filled.checklist.length) {
        await insertChecklistItems(
          tx,
          row!.id,
          filled.checklist.map((text) => ({ text })),
          actorUserId,
          { activity: false }
        )
      }
      if (filled.links.length) {
        await tx.insert(taskLink).values(
          filled.links.map((link) => ({
            id: randomUUID(),
            taskId: row!.id,
            kind: 'url',
            url: link.url,
            title: link.title,
            createdByUserId: actorUserId,
          }))
        )
      }
      if (kitName !== null && previousTaskId) {
        // New tasks only gain links, and nothing can link to them before commit: no cycle is possible.
        await tx
          .insert(taskDependency)
          .values({ taskId: row!.id, needsTaskId: previousTaskId, createdByUserId: actorUserId })
      }
      previousTaskId = row!.id
      inserted.push(row!)
    }
    options.beforeCommit?.()
    return { inserted, skipped }
  })

  return { created: await taskRowsToDtos(settings!.key, inserted, actorUserId), skipped }
}

/** The project's area ids by name key, and the area the epic gives its tasks (its own or its parent's). */
async function areaIdsByName(tx: Tx, projectId: string, epicId: string | null) {
  const rows = await listAreaRows(projectId, tx)
  let epicAreaId: string | null = null
  if (epicId) {
    const epics = await tx
      .select({
        id: epicTable.id,
        projectId: epicTable.projectId,
        areaId: epicTable.areaId,
        parentEpicId: epicTable.parentEpicId,
      })
      .from(epicTable)
      .where(eq(epicTable.id, epicId))
    epicAreaId = (await areasOfEpics(epics)).get(epicId)?.id ?? null
  }
  return { byName: new Map(rows.map((row) => [areaNameKey(row.name), row.id])), epicAreaId }
}

/** A blueprint's texts with the variables filled, its non-URL links moved into the description. */
export function fillBlueprint(
  blueprint: Pick<TaskBlueprintDto, 'title' | 'description' | 'checklist' | 'links'>,
  values: LibraryVariableValues
) {
  const links = blueprint.links.map((link) => ({
    url: fillVariables(link.url, values),
    title: link.title ? fillVariables(link.title, values) : null,
  }))
  const { taskLinks, descriptionLines } = splitFilledLinks(links)
  const description = descriptionWithLinks(fillVariables(blueprint.description, values), descriptionLines)
  return {
    title: fillVariables(blueprint.title, values).slice(0, 300),
    description: description.slice(0, TASK_DESCRIPTION_MAX),
    checklist: blueprint.checklist.map((text) => fillVariables(text, values).slice(0, 500)),
    links: taskLinks.map((link) => ({ url: link.url.slice(0, 2000), title: link.title?.slice(0, 200) ?? null })),
  }
}

/** Description images (`![name](/api/tasks/images/<id>)`) are served only to people who can open their task. */
const TASK_IMAGE_LINK = /!\[([^\]]*)\]\(\/api\/tasks\/images\/[^)\s]+\)/g

/** A task description as a blueprint keeps it: mentions as plain names, its own images as their names. */
export function blueprintDescriptionFrom(description: string): string {
  return mentionsToPlainText(description).replace(TASK_IMAGE_LINK, (_, name: string) =>
    name.trim() ? `(image: ${name.trim()})` : '(image)'
  )
}

/**
 * Saves a task to a workspace's library as a new blueprint: title, description (mentions as plain names, images as
 * their names), type, priority, checklist texts (all open), links and its area's name; appended to `kitId` when given. A project task
 * without a blueprint is then marked with the new one (`blueprint_id`, without touching `updatedAt`), so its epic counts
 * it as already present; one added from another blueprint keeps that one.
 */
export async function saveTaskToLibrary(
  organizationId: string,
  spaceRef: SpaceRef,
  source: Pick<TaskDto, 'id'>,
  actorUserId: string,
  input: { kitId?: string }
): Promise<TaskBlueprintDto> {
  const space = toSpace(spaceRef)
  return db.transaction(async (tx) => {
    // Library first, then the task: the only order these two locks are ever taken in.
    await lockLibrary(tx, organizationId)
    const row = await lockLiveTask(tx, spaceRef, source.id)
    const [checklist, links] = await Promise.all([
      tx
        .select({ text: taskChecklistItem.text })
        .from(taskChecklistItem)
        .where(eq(taskChecklistItem.taskId, row.id))
        .orderBy(asc(taskChecklistItem.position)),
      tx
        .select({ url: taskLink.url, title: taskLink.title })
        .from(taskLink)
        .where(eq(taskLink.taskId, row.id))
        .orderBy(asc(taskLink.createdAt), asc(taskLink.id)),
    ])
    const blueprint = await createBlueprint(
      organizationId,
      actorUserId,
      {
        title: row.title,
        description: blueprintDescriptionFrom(row.description),
        type: row.type as TaskType,
        priority: row.priority as TaskPriority,
        checklist: checklist.map((item) => item.text),
        links: links.slice(0, LIBRARY_LINKS_MAX).map((link) => ({ url: link.url, title: link.title })),
        areaName: space.kind === 'project' ? ((await areasOfTasks([row])).get(row.id)?.name ?? null) : null,
        kitIds: input.kitId ? [input.kitId] : undefined,
      },
      { tx }
    )
    if (space.kind === 'project' && !row.blueprintId) {
      await tx.update(task).set({ blueprintId: blueprint.id }).where(eq(task.id, row.id))
    }
    return blueprint
  })
}
