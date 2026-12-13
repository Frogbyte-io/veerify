/**
 * The task library of a workspace (Stage 12F): blueprints and kits. Every write runs in one transaction under the
 * workspace's library lock, which serializes positions, the caps and kit membership. Adding tasks from the library
 * is in `library-add.ts`.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  taskBlueprint,
  taskKit,
  taskKitItem,
  type TaskBlueprintRow,
  type TaskKitRow,
} from '~/server/database/schema/tasks'
import {
  blueprintVariables,
  LIBRARY_BLUEPRINTS_MAX,
  LIBRARY_KIT_ITEMS_MAX,
  LIBRARY_KITS_MAX,
  STARTER_KIT_NAME,
  type TaskBlueprintDto,
  type TaskKitDto,
} from '~/lib/task-library'
import { needsRebalance, positionBetween, type TaskPriority, type TaskType } from '~/lib/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type {
  CreateBlueprintInput,
  CreateKitInput,
  UpdateBlueprintInput,
  UpdateKitInput,
} from '~/server/utils/task-library-input'
import type { Tx } from './counter'
import { STARTER_KIT } from './library-starter'

import { AREA_NAME_MAX, normalizeAreaName } from '~/lib/task-areas'
export type { TaskBlueprintDto, TaskKitDto } from '~/lib/task-library'

export const LibraryErrorCode = {
  LIMIT: 'LIBRARY_LIMIT',
  KIT_NAME_TAKEN: 'LIBRARY_KIT_NAME_TAKEN',
  VARIABLES_MISSING: 'LIBRARY_VARIABLES_MISSING',
} as const

/** Who acts on the library: their id and whether they are a workspace owner or admin. */
export type LibraryActor = { userId: string; isAdmin: boolean }

function fail(statusCode: 400 | 403 | 404 | 409, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage: { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' }[statusCode],
    data: createErrorResponse(code, message),
  })
}

export function blueprintNotFound(): never {
  fail(404, ErrorCode.NOT_FOUND, 'Blueprint not found')
}

export function kitNotFound(): never {
  fail(404, ErrorCode.NOT_FOUND, 'Kit not found')
}

/** Serializes library writes of one workspace until the transaction ends. */
export async function lockLibrary(tx: Tx, organizationId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'task-library:' + organizationId}, 0))`)
}

type KitMembership = { kitId: string; blueprintId: string; position: number }

export function blueprintToDto(row: TaskBlueprintRow, kitIds: string[] = []): TaskBlueprintDto {
  const checklist = row.checklist ?? []
  const links = row.links ?? []
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    type: row.type as TaskType,
    priority: row.priority as TaskPriority,
    checklist,
    links,
    areaName: row.areaName ?? null,
    position: row.position,
    kitIds,
    variables: blueprintVariables({ title: row.title, description: row.description, checklist, links }),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function kitToDto(row: TaskKitRow, members: KitMembership[]): TaskKitDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    position: row.position,
    blueprintIds: members
      .filter((member) => member.kitId === row.id)
      .sort((a, b) => a.position - b.position)
      .map((member) => member.blueprintId),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function membershipsOf(executor: Pick<typeof db, 'select'>, organizationId: string): Promise<KitMembership[]> {
  return executor
    .select({ kitId: taskKitItem.kitId, blueprintId: taskKitItem.blueprintId, position: taskKitItem.position })
    .from(taskKitItem)
    .innerJoin(taskKit, eq(taskKit.id, taskKitItem.kitId))
    .where(eq(taskKit.organizationId, organizationId))
}

/** Each blueprint's kits, in kit order. */
function kitIdsByBlueprint(members: KitMembership[], kits: TaskKitRow[]): Map<string, string[]> {
  const order = new Map(kits.map((kit, index) => [kit.id, index]))
  const byBlueprint = new Map<string, string[]>()
  for (const member of members) {
    const list = byBlueprint.get(member.blueprintId) ?? []
    list.push(member.kitId)
    byBlueprint.set(member.blueprintId, list)
  }
  for (const list of byBlueprint.values()) list.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
  return byBlueprint
}

/** The workspace's blueprints and kits, each in library order. */
export async function getLibrary(
  organizationId: string
): Promise<{ blueprints: TaskBlueprintDto[]; kits: TaskKitDto[] }> {
  const [blueprints, kits, members] = await Promise.all([
    db
      .select()
      .from(taskBlueprint)
      .where(eq(taskBlueprint.organizationId, organizationId))
      .orderBy(asc(taskBlueprint.position), asc(taskBlueprint.createdAt)),
    db
      .select()
      .from(taskKit)
      .where(eq(taskKit.organizationId, organizationId))
      .orderBy(asc(taskKit.position), asc(taskKit.createdAt)),
    membershipsOf(db, organizationId),
  ])
  const kitIds = kitIdsByBlueprint(members, kits)
  const byKit = new Map<string, KitMembership[]>()
  for (const member of members) byKit.set(member.kitId, [...(byKit.get(member.kitId) ?? []), member])
  return {
    blueprints: blueprints.map((row) => blueprintToDto(row, kitIds.get(row.id) ?? [])),
    kits: kits.map((row) => kitToDto(row, byKit.get(row.id) ?? [])),
  }
}

/** Blueprints of the workspace by id (missing or foreign ids are absent). */
export async function blueprintsByIds(
  executor: Pick<typeof db, 'select'>,
  organizationId: string,
  ids: string[]
): Promise<TaskBlueprintRow[]> {
  if (!ids.length) return []
  return executor
    .select()
    .from(taskBlueprint)
    .where(and(eq(taskBlueprint.organizationId, organizationId), inArray(taskBlueprint.id, ids)))
}

async function blueprintRow(tx: Tx, organizationId: string, blueprintId: string): Promise<TaskBlueprintRow> {
  const [row] = await blueprintsByIds(tx, organizationId, [blueprintId])
  if (!row) blueprintNotFound()
  return row
}

async function kitRow(tx: Tx, organizationId: string, kitId: string): Promise<TaskKitRow> {
  const [row] = await tx
    .select()
    .from(taskKit)
    .where(and(eq(taskKit.id, kitId), eq(taskKit.organizationId, organizationId)))
  if (!row) kitNotFound()
  return row
}

/** Deleting is for the creator and workspace owners / admins. */
function assertMayDelete(actor: LibraryActor, createdByUserId: string | null, what: string) {
  if (actor.isAdmin || createdByUserId === actor.userId) return
  fail(403, ErrorCode.FORBIDDEN, `Only the person who added this ${what} and workspace admins can delete it`)
}

async function nextPosition(tx: Tx, table: typeof taskBlueprint | typeof taskKit, organizationId: string) {
  const [row] = await tx
    .select({ value: sql<number | null>`max(${table.position})` })
    .from(table)
    .where(eq(table.organizationId, organizationId))
  return positionBetween(row?.value ?? null, null)
}

async function nextKitItemPosition(tx: Tx, kitId: string): Promise<number> {
  const [row] = await tx
    .select({ value: sql<number | null>`max(${taskKitItem.position})` })
    .from(taskKitItem)
    .where(eq(taskKitItem.kitId, kitId))
  return positionBetween(row?.value ?? null, null)
}

async function assertBlueprintRoom(tx: Tx, organizationId: string, adding: number) {
  const [row] = await tx
    .select({ value: count() })
    .from(taskBlueprint)
    .where(eq(taskBlueprint.organizationId, organizationId))
  if ((row?.value ?? 0) + adding > LIBRARY_BLUEPRINTS_MAX) {
    fail(400, LibraryErrorCode.LIMIT, `A library holds up to ${LIBRARY_BLUEPRINTS_MAX} blueprints`)
  }
}

async function assertKitRoom(tx: Tx, organizationId: string) {
  const [row] = await tx.select({ value: count() }).from(taskKit).where(eq(taskKit.organizationId, organizationId))
  if ((row?.value ?? 0) + 1 > LIBRARY_KITS_MAX) {
    fail(400, LibraryErrorCode.LIMIT, `A library holds up to ${LIBRARY_KITS_MAX} kits`)
  }
}

async function assertKitNameFree(tx: Tx, organizationId: string, name: string, exceptId?: string) {
  const rows = await tx
    .select({ id: taskKit.id })
    .from(taskKit)
    .where(and(eq(taskKit.organizationId, organizationId), sql`lower(${taskKit.name}) = lower(${name})`))
  if (rows.some((row) => row.id !== exceptId)) {
    fail(409, LibraryErrorCode.KIT_NAME_TAKEN, 'A kit with this name already exists')
  }
}

/** 400 unless every id is a blueprint of the workspace. */
async function assertBlueprintsOf(tx: Tx, organizationId: string, ids: string[]) {
  const rows = await blueprintsByIds(tx, organizationId, ids)
  if (rows.length !== new Set(ids).size) fail(400, ErrorCode.VALIDATION_ERROR, 'Unknown blueprint in the list')
}

/**
 * A blueprint's area name as stored: spaces collapsed, at most 40 characters, null for none. The routes' schema does
 * the same; services called directly (MCP, Save to library, tests) rely on this.
 */
function blueprintAreaName(value: string | null | undefined): string | null {
  return normalizeAreaName(value ?? '').slice(0, AREA_NAME_MAX) || null
}

/** Inserts a blueprint (the caller holds the library lock and checked the cap). */
async function insertBlueprint(
  tx: Tx,
  organizationId: string,
  actorUserId: string,
  input: Omit<CreateBlueprintInput, 'organizationId' | 'kitIds'>
): Promise<TaskBlueprintRow> {
  const now = new Date()
  const [row] = await tx
    .insert(taskBlueprint)
    .values({
      id: randomUUID(),
      organizationId,
      title: input.title,
      description: input.description ?? '',
      type: input.type ?? 'task',
      priority: input.priority ?? 'none',
      checklist: input.checklist ?? [],
      links: (input.links ?? []).map((link) => ({ url: link.url, title: link.title ?? null })),
      areaName: blueprintAreaName(input.areaName),
      position: await nextPosition(tx, taskBlueprint, organizationId),
      createdByUserId: actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row!
}

/** Appends a blueprint to kits of the workspace (skips kits it is already in). */
async function appendToKits(tx: Tx, organizationId: string, blueprintId: string, kitIds: string[]) {
  for (const kitId of kitIds) {
    await kitRow(tx, organizationId, kitId)
    const [size] = await tx.select({ value: count() }).from(taskKitItem).where(eq(taskKitItem.kitId, kitId))
    if ((size?.value ?? 0) >= LIBRARY_KIT_ITEMS_MAX) {
      fail(400, LibraryErrorCode.LIMIT, `A kit holds up to ${LIBRARY_KIT_ITEMS_MAX} blueprints`)
    }
    await tx
      .insert(taskKitItem)
      .values({ kitId, blueprintId, position: await nextKitItemPosition(tx, kitId) })
      .onConflictDoNothing()
  }
}

/** Creates a blueprint, appended to the library (and to `kitIds`, when given). */
export async function createBlueprint(
  organizationId: string,
  actorUserId: string,
  input: CreateBlueprintInput,
  options: { tx?: Tx } = {}
): Promise<TaskBlueprintDto> {
  const run = async (tx: Tx) => {
    await lockLibrary(tx, organizationId)
    await assertBlueprintRoom(tx, organizationId, 1)
    const row = await insertBlueprint(tx, organizationId, actorUserId, input)
    if (input.kitIds?.length) await appendToKits(tx, organizationId, row.id, input.kitIds)
    return row
  }
  const row = options.tx ? await run(options.tx) : await db.transaction(run)
  return blueprintToDto(row, input.kitIds ?? [])
}

export async function updateBlueprint(
  organizationId: string,
  blueprintId: string,
  input: UpdateBlueprintInput
): Promise<TaskBlueprintDto> {
  const row = await db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    await blueprintRow(tx, organizationId, blueprintId)
    const patch: Partial<typeof taskBlueprint.$inferInsert> = { updatedAt: new Date() }
    if (input.title !== undefined) patch.title = input.title
    if (input.description !== undefined) patch.description = input.description
    if (input.type !== undefined) patch.type = input.type
    if (input.priority !== undefined) patch.priority = input.priority
    if (input.checklist !== undefined) patch.checklist = input.checklist
    if (input.areaName !== undefined) patch.areaName = blueprintAreaName(input.areaName)
    if (input.links !== undefined) {
      patch.links = input.links.map((link) => ({ url: link.url, title: link.title ?? null }))
    }
    const [updated] = await tx.update(taskBlueprint).set(patch).where(eq(taskBlueprint.id, blueprintId)).returning()
    return updated!
  })
  const kitIds = (
    await db.select({ kitId: taskKitItem.kitId }).from(taskKitItem).where(eq(taskKitItem.blueprintId, row.id))
  ).map((item) => item.kitId)
  return blueprintToDto(row, kitIds)
}

export async function deleteBlueprint(organizationId: string, blueprintId: string, actor: LibraryActor): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    const row = await blueprintRow(tx, organizationId, blueprintId)
    assertMayDelete(actor, row.createdByUserId, 'blueprint')
    // Kit items cascade; tasks keep their content and lose the link (`blueprint_id` set null).
    await tx.delete(taskBlueprint).where(eq(taskBlueprint.id, blueprintId))
  })
}

/**
 * Places `id` after `afterId` (null = first) among ordered rows; returns the new position, or null when the list had
 * to be renumbered (then `renumber` has written every position).
 */
async function placeAfter(
  rows: { id: string; position: number }[],
  id: string,
  afterId: string | null,
  renumber: (ordered: string[]) => Promise<void>,
  notFound: () => never
): Promise<number | null> {
  const others = rows.filter((row) => row.id !== id)
  let index = 0
  if (afterId !== null) {
    const found = others.findIndex((row) => row.id === afterId)
    if (found < 0) notFound()
    index = found + 1
  }
  const before = others[index - 1]?.position ?? null
  const after = others[index]?.position ?? null
  if (!needsRebalance(before, after)) return positionBetween(before, after)
  const ordered = others.map((row) => row.id)
  ordered.splice(index, 0, id)
  await renumber(ordered)
  return null
}

export async function moveBlueprint(
  organizationId: string,
  blueprintId: string,
  afterId: string | null
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    await blueprintRow(tx, organizationId, blueprintId)
    const rows = await tx
      .select({ id: taskBlueprint.id, position: taskBlueprint.position })
      .from(taskBlueprint)
      .where(eq(taskBlueprint.organizationId, organizationId))
      .orderBy(asc(taskBlueprint.position), asc(taskBlueprint.createdAt))
    const position = await placeAfter(
      rows,
      blueprintId,
      afterId,
      async (ordered) => {
        for (const [index, id] of ordered.entries()) {
          await tx
            .update(taskBlueprint)
            .set({ position: (index + 1) * 1024 })
            .where(eq(taskBlueprint.id, id))
        }
      },
      blueprintNotFound
    )
    if (position !== null) {
      await tx.update(taskBlueprint).set({ position }).where(eq(taskBlueprint.id, blueprintId))
    }
  })
}

/** Writes a kit's members in the given order (replacing what was there). */
async function setKitMembers(tx: Tx, kitId: string, blueprintIds: string[]) {
  await tx.delete(taskKitItem).where(eq(taskKitItem.kitId, kitId))
  if (!blueprintIds.length) return
  await tx
    .insert(taskKitItem)
    .values(blueprintIds.map((blueprintId, index) => ({ kitId, blueprintId, position: (index + 1) * 1024 })))
}

async function kitDto(tx: Tx | typeof db, row: TaskKitRow): Promise<TaskKitDto> {
  const members = await tx
    .select({ kitId: taskKitItem.kitId, blueprintId: taskKitItem.blueprintId, position: taskKitItem.position })
    .from(taskKitItem)
    .where(eq(taskKitItem.kitId, row.id))
  return kitToDto(row, members)
}

async function insertKit(
  tx: Tx,
  organizationId: string,
  actorUserId: string,
  input: Omit<CreateKitInput, 'organizationId'>
): Promise<TaskKitRow> {
  await assertKitRoom(tx, organizationId)
  await assertKitNameFree(tx, organizationId, input.name)
  if (input.blueprintIds?.length) await assertBlueprintsOf(tx, organizationId, input.blueprintIds)
  const now = new Date()
  const [row] = await tx
    .insert(taskKit)
    .values({
      id: randomUUID(),
      organizationId,
      name: input.name,
      description: input.description ?? '',
      position: await nextPosition(tx, taskKit, organizationId),
      createdByUserId: actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  if (input.blueprintIds?.length) await setKitMembers(tx, row!.id, input.blueprintIds)
  return row!
}

export async function createKit(
  organizationId: string,
  actorUserId: string,
  input: CreateKitInput
): Promise<TaskKitDto> {
  return db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    return kitDto(tx, await insertKit(tx, organizationId, actorUserId, input))
  })
}

export async function updateKit(organizationId: string, kitId: string, input: UpdateKitInput): Promise<TaskKitDto> {
  return db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    await kitRow(tx, organizationId, kitId)
    const patch: Partial<typeof taskKit.$inferInsert> = { updatedAt: new Date() }
    if (input.name !== undefined) {
      await assertKitNameFree(tx, organizationId, input.name, kitId)
      patch.name = input.name
    }
    if (input.description !== undefined) patch.description = input.description
    if (input.blueprintIds !== undefined) {
      await assertBlueprintsOf(tx, organizationId, input.blueprintIds)
      await setKitMembers(tx, kitId, input.blueprintIds)
    }
    const [row] = await tx.update(taskKit).set(patch).where(eq(taskKit.id, kitId)).returning()
    return kitDto(tx, row!)
  })
}

export async function deleteKit(organizationId: string, kitId: string, actor: LibraryActor): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    const row = await kitRow(tx, organizationId, kitId)
    assertMayDelete(actor, row.createdByUserId, 'kit')
    // The blueprints stay in the library.
    await tx.delete(taskKit).where(eq(taskKit.id, kitId))
  })
}

export async function moveKit(organizationId: string, kitId: string, afterId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    await kitRow(tx, organizationId, kitId)
    const rows = await tx
      .select({ id: taskKit.id, position: taskKit.position })
      .from(taskKit)
      .where(eq(taskKit.organizationId, organizationId))
      .orderBy(asc(taskKit.position), asc(taskKit.createdAt))
    const position = await placeAfter(
      rows,
      kitId,
      afterId,
      async (ordered) => {
        for (const [index, id] of ordered.entries()) {
          await tx
            .update(taskKit)
            .set({ position: (index + 1) * 1024 })
            .where(eq(taskKit.id, id))
        }
      },
      kitNotFound
    )
    if (position !== null) await tx.update(taskKit).set({ position }).where(eq(taskKit.id, kitId))
  })
}

/** Adds the neutral example kit and its blueprints (on request only; 409 when a kit of that name exists). */
export async function addStarterKit(organizationId: string, actorUserId: string): Promise<TaskKitDto> {
  return db.transaction(async (tx) => {
    await lockLibrary(tx, organizationId)
    await assertKitNameFree(tx, organizationId, STARTER_KIT_NAME)
    await assertBlueprintRoom(tx, organizationId, STARTER_KIT.length)
    const ids: string[] = []
    for (const blueprint of STARTER_KIT) {
      ids.push((await insertBlueprint(tx, organizationId, actorUserId, blueprint)).id)
    }
    const kit = await insertKit(tx, organizationId, actorUserId, {
      name: STARTER_KIT_NAME,
      description: 'An example kit for a new hardware revision. Edit or delete it freely.',
      blueprintIds: ids,
    })
    return kitDto(tx, kit)
  })
}
