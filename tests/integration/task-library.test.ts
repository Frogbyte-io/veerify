import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * Task library (Stage 12F) against a real Postgres: blueprints and kits, adding tasks from a kit with variables,
 * checklists, links and "already has", Save to library, and the add route with its access check.
 */

const state = vi.hoisted(() => ({
  userId: '',
  params: {} as Record<string, string>,
  body: undefined as unknown,
  status: 0,
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('getQuery', () => ({}))
vi.stubGlobal('createError', (input: Record<string, unknown>) =>
  Object.assign(new Error(String(input.statusMessage)), input)
)
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => (state.status = status))
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async () => ({ user: { id: state.userId, name: state.userId } }),
}))

const { db } = await import('../../server/database/drizzle')
const { task, taskBlueprint } = await import('../../server/database/schema/tasks')
const { taskFixture } = await import('./task-fixtures')
const library = await import('../../server/services/tasks/library')
const { addTasksFromLibrary, existingFromLibrary, saveTaskToLibrary } =
  await import('../../server/services/tasks/library-add')
const { listChecklistItems, addChecklistItem } = await import('../../server/services/tasks/checklist')
const { listTaskLinks, addTaskLink } = await import('../../server/services/tasks/links')
const { listTaskActivity } = await import('../../server/services/tasks/activity')
const { createEpic } = await import('../../server/services/tasks/epics')
const { createArea } = await import('../../server/services/tasks/areas')
const { createPersonalTask, createTask, getTask, softDeleteTask } = await import('../../server/services/tasks/tasks')
const { personalSpace } = await import('../../server/services/tasks/space')
const { STARTER_KIT_NAME } = await import('../../lib/task-library')
const addRoute = (await import('../../server/api/tasks/projects/[projectId]/from-library.post')).default

const f = taskFixture('task_library')
const owner = () => ({ userId: f.ownerId, isAdmin: true })
const memberActor = () => ({ userId: f.memberId, isAdmin: false })

async function expectStatus(promise: Promise<unknown>, statusCode: number, code?: string) {
  const error = (await promise.then(
    () => null,
    (err: unknown) => err
  )) as { statusCode?: number; data?: { error?: { code?: string } } } | null
  expect(error?.statusCode).toBe(statusCode)
  if (code) expect(error?.data?.error?.code).toBe(code)
}

describe('task library (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)

  it('creates, edits, orders and groups blueprints into kits', async () => {
    const a = await library.createBlueprint(f.orgId, f.memberId, { title: 'Schematic review for {product}' })
    const b = await library.createBlueprint(f.orgId, f.memberId, {
      title: 'BOM rev {rev}',
      checklist: ['Part numbers'],
      links: [{ url: '{folder}/bom', title: 'BOM' }],
    })
    expect(b.variables).toEqual(['rev', 'folder'])
    const kit = await library.createKit(f.orgId, f.memberId, { name: 'Release', blueprintIds: [b.id, a.id] })
    expect(kit.blueprintIds).toEqual([b.id, a.id])
    const c = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Upload', kitIds: [kit.id] })
    expect(c.kitIds).toEqual([kit.id])

    await library.moveBlueprint(f.orgId, c.id, null)
    const got = await library.getLibrary(f.orgId)
    expect(got.blueprints.map((x) => x.title)).toEqual(['Upload', 'Schematic review for {product}', 'BOM rev {rev}'])
    expect(got.kits.find((k) => k.id === kit.id)?.blueprintIds).toEqual([b.id, a.id, c.id])

    const edited = await library.updateKit(f.orgId, kit.id, { blueprintIds: [a.id, c.id], name: 'Release kit' })
    expect(edited).toMatchObject({ name: 'Release kit', blueprintIds: [a.id, c.id] })
    const updated = await library.updateBlueprint(f.orgId, a.id, { priority: 'high', checklist: ['One', 'Two'] })
    expect(updated).toMatchObject({ priority: 'high', checklist: ['One', 'Two'], kitIds: [kit.id] })

    await expectStatus(library.createKit(f.orgId, f.ownerId, { name: 'release KIT' }), 409, 'LIBRARY_KIT_NAME_TAKEN')
    // Another workspace cannot see or use these.
    await expectStatus(library.updateBlueprint(f.otherOrgId, a.id, { title: 'x' }), 404)
    await expectStatus(library.createKit(f.otherOrgId, f.outsiderId, { name: 'X', blueprintIds: [a.id] }), 400)
    expect((await library.getLibrary(f.otherOrgId)).blueprints).toEqual([])

    // Deleting: the creator or a workspace admin.
    await expectStatus(library.deleteBlueprint(f.orgId, c.id, memberActor()), 403)
    await library.deleteBlueprint(f.orgId, c.id, owner())
    await library.deleteKit(f.orgId, kit.id, memberActor())
    const after = await library.getLibrary(f.orgId)
    expect(after.kits.some((k) => k.id === kit.id)).toBe(false)
    expect(after.blueprints.some((x) => x.id === a.id)).toBe(true)
    await library.deleteBlueprint(f.orgId, a.id, memberActor())
    await library.deleteBlueprint(f.orgId, b.id, memberActor())
  })

  it('adds the starter kit once', async () => {
    const kit = await library.addStarterKit(f.orgId, f.memberId)
    expect(kit.name).toBe(STARTER_KIT_NAME)
    expect(kit.blueprintIds).toHaveLength(8)
    await expectStatus(library.addStarterKit(f.orgId, f.memberId), 409, 'LIBRARY_KIT_NAME_TAKEN')
    await library.deleteKit(f.orgId, kit.id, owner())
    for (const id of kit.blueprintIds) await library.deleteBlueprint(f.orgId, id, owner())
  })

  it('adds a kit to an epic in kit order with checklists, links and the blueprint, skipping what it has', async () => {
    const schematic = await library.createBlueprint(f.orgId, f.ownerId, {
      title: 'Schematic review for {product} rev {rev}',
      checklist: ['Power budget for {product}', 'Test points'],
      links: [{ url: 'https://files.example.com/{rev}', title: 'Design' }],
    })
    const bom = await library.createBlueprint(f.orgId, f.ownerId, {
      title: 'BOM for {product}',
      priority: 'high',
      type: 'story',
      description: 'Every line has a part number.',
      links: [{ url: '{folder}/production/', title: null }],
    })
    const upload = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Upload production files' })
    const kit = await library.createKit(f.orgId, f.ownerId, {
      name: 'Board revision',
      blueprintIds: [schematic.id, bom.id, upload.id],
    })
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Rev B' })
    const variables = { product: 'Acme', rev: 'B', folder: 'Products/Acme' }

    await expectStatus(
      addTasksFromLibrary(f.proj, f.memberId, { kitId: kit.id, epicId: epic.id, variables: { product: 'Acme' } }),
      400,
      'LIBRARY_VARIABLES_MISSING'
    )

    // Picked out of order: the kit's order wins.
    const first = await addTasksFromLibrary(f.proj, f.memberId, {
      kitId: kit.id,
      blueprintIds: [bom.id, schematic.id],
      epicId: epic.id,
      variables,
    })
    expect(first.created.map((t) => t.title)).toEqual(['Schematic review for Acme rev B', 'BOM for Acme'])
    expect(first.skipped).toEqual([])
    const [s, b] = first.created
    expect(s).toMatchObject({ status: 'todo', epicId: epic.id, blueprintId: schematic.id, assignees: [] })
    expect(s!.position).toBeLessThan(b!.position)
    expect(s!.checklist).toEqual({ done: 0, total: 2 })
    // A kit's tasks are chained: each needs the one before (#287).
    expect(s!.needs).toEqual([])
    expect(b!.needs.map((ref) => ref.id)).toEqual([s!.id])
    expect(b!.readiness).toBe('blocked')
    expect(b).toMatchObject({ priority: 'high', type: 'story' })
    expect(b!.description).toBe('Every line has a part number.\n\n**Links**\n\n- `Products/Acme/production/`')
    expect((await listChecklistItems(f.proj.id, s!.id)).map((i) => i.text)).toEqual([
      'Power budget for Acme',
      'Test points',
    ])
    expect((await listTaskLinks(f.proj.id, s!.id)).map((l) => [l.url, l.title])).toEqual([
      ['https://files.example.com/B', 'Design'],
    ])
    const activity = await listTaskActivity(f.proj.id, s!.id)
    expect(activity.map((entry) => [entry.kind, entry.data])).toEqual([
      ['created', { source: 'library', kit: 'Board revision' }],
    ])

    const existing = await existingFromLibrary(f.proj, 'VEER', epic.id)
    expect(existing.map((e) => e.blueprintId).sort()).toEqual([schematic.id, bom.id].sort())
    expect(await existingFromLibrary(f.proj, 'VEER', null)).toEqual([])

    // The whole kit again: only what the epic lacks.
    const second = await addTasksFromLibrary(f.proj, f.memberId, { kitId: kit.id, epicId: epic.id, variables })
    expect(second.created.map((t) => t.title)).toEqual(['Upload production files'])
    expect(second.skipped.map((x) => x.blueprintId)).toEqual([schematic.id, bom.id])
    // It needs the epic's existing task of the kit's previous blueprint.
    expect(second.created[0]!.needs.map((ref) => ref.id)).toEqual([b!.id])

    // A deleted task no longer counts.
    await softDeleteTask(f.proj.id, s!.id, f.ownerId)
    expect((await existingFromLibrary(f.proj, 'VEER', epic.id)).some((e) => e.taskId === s!.id)).toBe(false)

    // Without a kit: the order sent; without an epic nothing is skipped.
    const loose = await addTasksFromLibrary(f.proj, f.memberId, { blueprintIds: [upload.id, bom.id], variables })
    expect(loose.created.map((t) => t.title)).toEqual(['Upload production files', 'BOM for Acme'])
    expect(loose.created.every((t) => t.epicId === null)).toBe(true)
    // Picked without a kit: no order is implied, so nothing is chained.
    expect(loose.created.every((t) => t.needs.length === 0)).toBe(true)

    await expectStatus(
      addTasksFromLibrary(f.proj, f.memberId, { kitId: kit.id, blueprintIds: ['nope'], variables }),
      400
    )
    const foreignEpic = await createEpic(f.other, f.ownerId, { title: 'Elsewhere' })
    await expectStatus(
      addTasksFromLibrary(f.proj, f.memberId, { blueprintIds: [upload.id], epicId: foreignEpic.id }),
      400
    )

    // Deleting a blueprint keeps the tasks and drops their link to it.
    await library.deleteBlueprint(f.orgId, upload.id, owner())
    const kept = await getTask(f.proj.id, loose.created[0]!.id)
    expect(kept).toMatchObject({ title: 'Upload production files', blueprintId: null })
  })

  it('gives added tasks the blueprint’s area by name, unless their epic gives it; saves a task’s area', async () => {
    const firmware = await createArea(f.proj.id, f.ownerId, { name: 'Firmware' })
    const hardware = await createArea(f.proj.id, f.ownerId, { name: 'Hardware' })
    const flash = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Flash test', areaName: 'firmware' })
    const case_ = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Case fit', areaName: ' Hardware ' })
    const docs = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Docs', areaName: 'Writing' })
    expect(case_.areaName).toBe('Hardware')
    expect((await library.updateBlueprint(f.orgId, docs.id, { areaName: '' })).areaName).toBeNull()
    await library.updateBlueprint(f.orgId, docs.id, { areaName: 'Writing' })
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Boards', areaId: hardware.id })

    const added = await addTasksFromLibrary(f.proj, f.memberId, {
      blueprintIds: [flash.id, case_.id, docs.id],
      epicId: epic.id,
    })
    expect(added.created.map((t) => [t.title, t.areaId, t.area?.name ?? null])).toEqual([
      ['Flash test', firmware.id, 'Firmware'],
      // The epic already gives Hardware: the task follows its epic.
      ['Case fit', null, 'Hardware'],
      // No area of that name in this project: left to the epic.
      ['Docs', null, 'Hardware'],
    ])

    const saved = await saveTaskToLibrary(f.orgId, f.proj.id, added.created[1]!, f.ownerId, {})
    expect(saved.areaName).toBe('Hardware')
    const personal = await createPersonalTask(f.ownerId, { title: 'No area here' })
    expect((await saveTaskToLibrary(f.orgId, personalSpace(f.ownerId), personal, f.ownerId, {})).areaName).toBeNull()
  })

  it('saves a project task and a personal task to the library', async () => {
    const t = await createTask(f.proj, f.ownerId, {
      title: 'Ship the release',
      description: `Ask @[Alex](user:${f.memberId}) first.`,
      priority: 'urgent',
    })
    await addChecklistItem(f.proj.id, t.id, f.ownerId, { text: 'Tag it' })
    await addTaskLink(f.proj.id, t.id, f.ownerId, { url: 'https://example.com/notes', title: 'Notes' })
    const kit = await library.createKit(f.orgId, f.ownerId, { name: 'Launch' })
    const before = await getTask(f.proj.id, t.id)

    const blueprint = await saveTaskToLibrary(f.orgId, f.proj.id, before!, f.memberId, { kitId: kit.id })
    expect(blueprint).toMatchObject({
      title: 'Ship the release',
      description: 'Ask @Alex first.',
      priority: 'urgent',
      checklist: ['Tag it'],
      links: [{ url: 'https://example.com/notes', title: 'Notes' }],
      kitIds: [kit.id],
      createdByUserId: f.memberId,
    })
    const after = await getTask(f.proj.id, t.id)
    expect(after).toMatchObject({ blueprintId: blueprint.id, updatedAt: before!.updatedAt })

    const mine = await createPersonalTask(f.ownerId, { title: 'Personal routine' })
    const fromPersonal = await saveTaskToLibrary(f.orgId, personalSpace(f.ownerId), mine, f.ownerId, {})
    expect(fromPersonal.title).toBe('Personal routine')
    const [row] = await db.select().from(task).where(eq(task.id, mine.id))
    expect(row!.blueprintId).toBeNull()
    expect((await db.select().from(taskBlueprint).where(eq(taskBlueprint.id, fromPersonal.id))).length).toBe(1)
  })

  it('asks only for the variables of tasks it creates, and keeps a task’s first blueprint when saved again', async () => {
    const withFolder = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Upload to {folder}' })
    const plain = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Plain step' })
    const kit = await library.createKit(f.orgId, f.ownerId, {
      name: `Variables ${Date.now()}`,
      blueprintIds: [withFolder.id, plain.id],
    })
    const epic = await createEpic(f.proj, f.ownerId, { title: 'Variables epic' })
    const first = await addTasksFromLibrary(f.proj, f.ownerId, {
      blueprintIds: [withFolder.id],
      epicId: epic.id,
      variables: { folder: 'x' },
    })
    // The epic has the {folder} one: the rest of the kit needs no variables.
    const rest = await addTasksFromLibrary(f.proj, f.ownerId, { kitId: kit.id, epicId: epic.id })
    expect(rest.created.map((t) => t.title)).toEqual(['Plain step'])

    const added = first.created[0]!
    const resaved = await saveTaskToLibrary(f.orgId, f.proj.id, added, f.ownerId, {})
    expect(resaved.title).toBe('Upload to x')
    expect((await getTask(f.proj.id, added.id))?.blueprintId).toBe(withFolder.id)
  })

  it('keeps a kit at 100 blueprints and drops task images from saved descriptions', async () => {
    const ids: string[] = []
    for (let i = 0; i < 100; i++) {
      ids.push((await library.createBlueprint(f.orgId, f.ownerId, { title: `Bulk ${i}` })).id)
    }
    const kit = await library.createKit(f.orgId, f.ownerId, { name: `Full ${Date.now()}`, blueprintIds: ids })
    await expectStatus(
      library.createBlueprint(f.orgId, f.ownerId, { title: 'One more', kitIds: [kit.id] }),
      400,
      'LIBRARY_LIMIT'
    )
    const whole = await addTasksFromLibrary(f.other, f.ownerId, { kitId: kit.id })
    expect(whole.created).toHaveLength(100)

    const t = await createTask(f.proj, f.ownerId, {
      title: 'With a picture',
      description: 'See ![board.png](/api/tasks/images/abc-123) here.',
    })
    const saved = await saveTaskToLibrary(f.orgId, f.proj.id, t, f.ownerId, {})
    expect(saved.description).toBe('See (image: board.png) here.')
    for (const id of ids) await library.deleteBlueprint(f.orgId, id, owner())
  })

  it('serves the add route to project members only', async () => {
    const blueprint = await library.createBlueprint(f.orgId, f.ownerId, { title: 'Route task' })
    state.params = { projectId: f.proj.id }
    state.body = { blueprintIds: [blueprint.id] }
    state.userId = f.memberId
    const result = (await (addRoute as (event: unknown) => Promise<{ data: { created: { title: string }[] } }>)({
      path: '/',
      context: { params: { projectId: f.proj.id } },
    })) as { data: { created: { title: string }[] } }
    expect(state.status).toBe(201)
    expect(result.data.created.map((t) => t.title)).toEqual(['Route task'])

    state.userId = f.outsiderId
    await expectStatus(
      (addRoute as (event: unknown) => Promise<unknown>)({ path: '/', context: { params: { projectId: f.proj.id } } }),
      403
    )
  })
})
