import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { task as taskTable, taskDependency } from '../../server/database/schema/tasks'
import {
  applyTaskDependencyChanges,
  dependencyInfoOfTasks,
  type DependencyChange,
} from '../../server/services/tasks/dependencies'
import {
  createPersonalTask,
  createTask,
  getTask,
  listTasksAcross,
  restoreTask,
  softDeleteTask,
  updateTask,
} from '../../server/services/tasks/tasks'
import { transferBetweenProjects, transferToPersonal } from '../../server/services/tasks/transfer'
import { personalSpace } from '../../server/services/tasks/space'
import { taskFixture } from './task-fixtures'

const published = vi.hoisted(() => [] as string[])
vi.mock('~/server/utils/task-realtime', async (orig) => ({
  ...(await (orig as () => Promise<Record<string, unknown>>)()),
  publishTasksChanged: async (space: { kind: string; projectId?: string; userId?: string }) => {
    published.push(space.kind === 'project' ? `p:${space.projectId}` : `u:${space.userId}`)
  },
}))

const f = taskFixture('task_deps')

const add = (taskId: string, needsTaskId: string): DependencyChange => ({ action: 'add', taskId, needsTaskId })
const remove = (taskId: string, needsTaskId: string): DependencyChange => ({ action: 'remove', taskId, needsTaskId })

async function link(actor: string, ...changes: DependencyChange[]) {
  return (await applyTaskDependencyChanges(actor, changes)).results
}

async function edges() {
  const ids = (
    await db
      .select({ id: taskTable.id })
      .from(taskTable)
      .where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
  ).map((row) => row.id)
  if (!ids.length) return []
  return db.select().from(taskDependency).where(inArray(taskDependency.taskId, ids))
}

describe('task dependencies (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)
  beforeEach(async () => {
    await db.delete(taskTable).where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskTable).where(inArray(taskTable.ownerUserId, [f.ownerId, f.memberId]))
    await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.other.id))
  })

  it('links, reports unchanged for a duplicate, and computes Ready / Blocked and unlocks', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Schematic', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'Layout', status: 'todo' })
    const c = await createTask(f.proj, f.ownerId, { title: 'Order boards', status: 'backlog' })
    const results = await link(f.memberId, add(b.id, a.id), add(c.id, b.id))
    expect(results.map((r) => r.outcome)).toEqual(['added', 'added'])
    expect((await link(f.memberId, add(b.id, a.id)))[0]!.outcome).toBe('unchanged')

    const dtoA = (await getTask(f.proj.id, a.id, f.memberId))!
    const dtoB = (await getTask(f.proj.id, b.id, f.memberId))!
    const dtoC = (await getTask(f.proj.id, c.id, f.memberId))!
    expect(dtoA.readiness).toBe('ready')
    expect(dtoA.unlocks.map((ref) => ref.key)).toEqual([dtoB.key])
    expect(dtoA.unlocks[0]!.readiness).toBe('blocked')
    expect(dtoB.readiness).toBe('blocked')
    expect(dtoB.needs.map((ref) => ref.key)).toEqual([dtoA.key])
    expect(dtoC.readiness).toBe('blocked')

    // Completing A makes B ready: the completed task's unlocks say so (the "now ready" toast).
    const { task: done } = await updateTask(f.proj.id, a.id, f.memberId, { status: 'done' })
    expect(done.unlocks.map((ref) => [ref.key, ref.readiness])).toEqual([[dtoB.key, 'ready']])
    expect((await getTask(f.proj.id, b.id, f.memberId))!.readiness).toBe('ready')
    // A Backlog task without open needs is neither ready nor blocked; in progress is null too.
    await updateTask(f.proj.id, b.id, f.memberId, { status: 'done' })
    expect((await getTask(f.proj.id, c.id, f.memberId))!.readiness).toBeNull()
  })

  it('filters lists by readiness', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'First', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'Second', status: 'todo' })
    await createTask(f.proj, f.ownerId, { title: 'Later', status: 'backlog' })
    await link(f.ownerId, add(b.id, a.id))
    const list = async (readiness: 'ready' | 'blocked') =>
      (
        await listTasksAcross({
          projectIds: [f.proj.id],
          personalOwnerId: null,
          actorUserId: f.ownerId,
          filters: { readiness },
          limit: 50,
          offset: 0,
        })
      ).tasks.map((t) => t.title)
    expect(await list('ready')).toEqual(['First'])
    expect(await list('blocked')).toEqual(['Second'])
  })

  it('refuses self-links, cycles (direct and through others) and reports the path', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'todo' })
    const c = await createTask(f.other, f.ownerId, { title: 'C', status: 'todo' })
    expect((await link(f.ownerId, add(a.id, a.id)))[0]!.error?.statusCode).toBe(400)
    await link(f.ownerId, add(a.id, b.id), add(b.id, c.id))
    const direct = (await link(f.ownerId, add(b.id, a.id)))[0]!
    expect(direct.outcome).toBe('refused')
    expect(direct.error?.code).toBe('DEPENDENCY_CYCLE')
    const through = (await link(f.ownerId, add(c.id, a.id)))[0]!
    expect(through.error?.code).toBe('DEPENDENCY_CYCLE')
    expect(through.error?.message).toContain('→')
    expect(await edges()).toHaveLength(2)
  })

  it('dry run checks every change against the graph as earlier changes leave it, and stores nothing', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'todo' })
    const { results, changed } = await applyTaskDependencyChanges(f.ownerId, [add(a.id, b.id), add(b.id, a.id)], {
      dryRun: true,
    })
    expect(results.map((r) => r.outcome)).toEqual(['added', 'refused'])
    expect(changed).toBe(false)
    expect(await edges()).toHaveLength(0)
  })

  it('removes first, then adds, in one call', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'todo' })
    await link(f.ownerId, add(a.id, b.id))
    // Turning the link around works because the removal applies before the addition.
    const results = await link(f.ownerId, add(b.id, a.id), remove(a.id, b.id))
    expect(results.map((r) => r.outcome)).toEqual(['added', 'removed'])
    expect((await link(f.ownerId, remove(a.id, b.id)))[0]!.outcome).toBe('unchanged')
  })

  it('keeps workspaces and spaces apart and needs access to both tasks', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const mine = await createPersonalTask(f.ownerId, { title: 'Mine' })
    const yours = await createPersonalTask(f.memberId, { title: 'Yours' })
    const mine2 = await createPersonalTask(f.ownerId, { title: 'Mine too', status: 'todo' })
    expect((await link(f.ownerId, add(a.id, mine.id)))[0]!.error?.statusCode).toBe(400)
    expect((await link(f.ownerId, add(mine.id, yours.id)))[0]!.error?.statusCode).toBe(404)
    expect((await link(f.outsiderId, add(a.id, a.id)))[0]!.error?.statusCode).toBe(404)
    expect((await link(f.ownerId, add(mine2.id, mine.id)))[0]!.outcome).toBe('added')
    const dto = (await getTask(personalSpace(f.ownerId), mine2.id, f.ownerId))!
    expect(dto.readiness).toBe('blocked')

    // The bulk route's workspace: project tasks of another workspace count as not found.
    const { results } = await applyTaskDependencyChanges(f.ownerId, [add(a.id, a.id)], { organizationId: 'elsewhere' })
    expect(results[0]!.error?.statusCode).toBe(404)
  })

  it('hides links to projects the viewer cannot open but still counts them as blocking', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'Visible', status: 'todo' })
    const hidden = await createTask(f.other, f.ownerId, { title: 'Secret', status: 'todo' })
    await link(f.ownerId, add(a.id, hidden.id))
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
    const asMember = (await getTask(f.proj.id, a.id, f.memberId))!
    expect(asMember.needs).toEqual([])
    expect(asMember.needsHidden).toBe(1)
    expect(asMember.readiness).toBe('blocked')
    const asOwner = (await getTask(f.proj.id, a.id, f.ownerId))!
    expect(asOwner.needs.map((ref) => ref.title)).toEqual(['Secret'])
    // Without a viewer only same-project links are listed.
    const [row] = await db.select().from(taskTable).where(eq(taskTable.id, a.id))
    expect((await dependencyInfoOfTasks([row!])).get(a.id)!.needs).toEqual([])
    // The member cannot link it either.
    const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'todo' })
    expect((await link(f.memberId, add(b.id, hidden.id)))[0]!.error?.statusCode).toBe(404)
  })

  it('ignores deleted tasks until they are restored', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'todo' })
    await link(f.ownerId, add(b.id, a.id))
    await softDeleteTask(f.proj.id, a.id, f.ownerId)
    const dto = (await getTask(f.proj.id, b.id, f.ownerId))!
    expect(dto.needs).toEqual([])
    expect(dto.readiness).toBe('ready')
    await restoreTask(f.proj.id, a.id, f.ownerId)
    expect((await getTask(f.proj.id, b.id, f.ownerId))!.readiness).toBe('blocked')
  })

  it('keeps links on a move between projects and drops them on a move to personal tasks', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', status: 'todo' })
    const c = await createTask(f.proj, f.ownerId, { title: 'C', status: 'todo' })
    await link(f.ownerId, add(b.id, a.id), add(c.id, b.id))
    await transferBetweenProjects(f.proj.id, b.id, f.other, f.ownerId)
    expect(await edges()).toHaveLength(2)
    published.length = 0
    const moved = await transferToPersonal(f.other.id, b.id, { id: f.ownerId, canManage: true })
    expect(moved.needs).toEqual([])
    expect(moved.unlocks).toEqual([])
    expect(await edges()).toHaveLength(0)
    // A and C stay in the first project and now read another readiness: its space is told to refresh.
    expect(published).toContain(`p:${f.proj.id}`)
  })

  it('checks cycles in links walked, not paths: a wide layered graph stays fast', async () => {
    // 8 layers of 5 tasks, each needing every task of the next layer: 5^7 paths from the top, 140 links.
    const layers: { id: string }[][] = []
    for (let layer = 0; layer < 8; layer++) {
      layers.push(
        await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            createTask(f.proj, f.ownerId, { title: `L${layer}-${i}`, status: 'todo' })
          )
        )
      )
    }
    const links = layers
      .slice(0, -1)
      .flatMap((layer, index) => layer.flatMap((t) => layers[index + 1]!.map((next) => add(t.id, next.id))))
    expect((await link(f.ownerId, ...links)).every((r) => r.outcome === 'added')).toBe(true)
    const top = layers[0]![0]!
    const bottom = layers[7]![0]!
    const started = Date.now()
    // No cycle: a new top-level task needing the top one walks the whole graph.
    const extra = await createTask(f.proj, f.ownerId, { title: 'Extra', status: 'todo' })
    expect((await link(f.ownerId, add(extra.id, top.id)))[0]!.outcome).toBe('added')
    // A cycle through all eight layers names the path.
    const cycle = (await link(f.ownerId, add(bottom.id, top.id)))[0]!
    expect(Date.now() - started).toBeLessThan(5000)
    expect(cycle.error?.code).toBe('DEPENDENCY_CYCLE')
    expect(cycle.error?.message.split('→')).toHaveLength(8)
  })

  it('never lets two concurrent writes close a cycle', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A', status: 'todo' })
    const b = await createTask(f.other, f.ownerId, { title: 'B', status: 'todo' })
    for (let round = 0; round < 5; round++) {
      await db.delete(taskDependency).where(inArray(taskDependency.taskId, [a.id, b.id]))
      const [one, two] = await Promise.all([link(f.ownerId, add(a.id, b.id)), link(f.memberId, add(b.id, a.id))])
      const outcomes = [one[0]!.outcome, two[0]!.outcome].sort()
      expect(outcomes).toEqual(['added', 'refused'])
    }
  })
})
