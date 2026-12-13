import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { notification } from '../../server/database/schema/notifications'
import {
  epic as epicTable,
  task as taskTable,
  taskArea,
  taskDependency,
  taskPlanProposal,
} from '../../server/database/schema/tasks'
import { addDefaultAreas } from '../../server/services/tasks/areas'
import { applyTaskDependencyChanges } from '../../server/services/tasks/dependencies'
import { createEpic, getEpic } from '../../server/services/tasks/epics'
import { readProjectPlan } from '../../server/services/tasks/plan'
import { buildPlanInput, generatePlanProposal } from '../../server/services/tasks/plan-generator'
import {
  applyPlanProposal,
  dismissPlanProposal,
  listPlanProposals,
  proposePlanChanges,
} from '../../server/services/tasks/plan-proposals'
import { createTask, getTask, softDeleteTask } from '../../server/services/tasks/tasks'
import { PLAN_OPEN_PROPOSALS_MAX } from '../../lib/task-plan'
import { planPanelLink } from '../../server/services/tasks/plan-notify'
import { taskFixture } from './task-fixtures'
import { addChecklistItem, updateChecklistItem } from '../../server/services/tasks/checklist'

const f = taskFixture('task_plan')

function errorOf(error: unknown) {
  return (error as { data?: { error?: { code?: string; details?: Record<string, unknown> } } }).data?.error
}

async function caught(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a refusal')
}

async function link(taskId: string, needsTaskId: string) {
  await applyTaskDependencyChanges(f.ownerId, [{ action: 'add', taskId, needsTaskId }])
}

const propose = (inputs: Parameters<typeof proposePlanChanges>[0]['inputs'], actor = f.memberId) =>
  proposePlanChanges({ project: f.proj, actorUserId: actor, source: 'agent', inputs })

describe('plan read, plan proposals and Plan with AI (real Postgres)', () => {
  beforeAll(f.setup)
  afterAll(f.teardown)
  beforeEach(async () => {
    await db.delete(taskPlanProposal).where(inArray(taskPlanProposal.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskTable).where(inArray(taskTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(epicTable).where(inArray(epicTable.projectId, [f.proj.id, f.other.id]))
    await db.delete(taskArea).where(inArray(taskArea.projectId, [f.proj.id, f.other.id]))
  })

  it('reads the whole project: outline, needs and unlocks, areas, epics, an epic filter', async () => {
    const [hw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const board = await createEpic(f.proj, f.ownerId, { title: 'Board revision', areaId: hw!.id })
    const bom = await createTask(f.proj, f.ownerId, { title: 'Write the BOM', epicId: board.id, status: 'todo' })
    const order = await createTask(f.proj, f.ownerId, {
      title: 'Order parts | rev B',
      epicId: board.id,
      status: 'todo',
    })
    const loose = await createTask(f.proj, f.ownerId, { title: 'Loose task', status: 'todo' })
    await link(order.id, bom.id)
    await addChecklistItem(f.proj.id, order.id, f.ownerId, { text: 'Quote' })
    const second = await addChecklistItem(f.proj.id, order.id, f.ownerId, { text: 'Pay' })
    await updateChecklistItem(f.proj.id, order.id, second.id, f.ownerId, { done: true })

    const plan = await readProjectPlan(f.proj, f.memberId)
    expect(plan.project.key).toBe('VEER')
    expect(plan.areas.map((a) => a.name)).toContain('Hardware')
    expect(plan.epics).toEqual([expect.objectContaining({ key: board.key, area: 'Hardware', done: 0, total: 2 })])
    expect(plan.counts).toEqual({ tasks: 3, open: 3, done: 0 })
    expect(plan.outline).toContain(
      `${order.key} | todo/blocked | Hardware | ${board.key} | needs ${bom.key} | 1/2 | Order parts / rev B`
    )
    expect(plan.outline).toContain(`${loose.key} | todo/ready | - | - | - | - | Loose task`)
    expect(plan.tasks.find((t) => t.key === order.key)?.checklist).toEqual({ done: 1, total: 2 })
    expect(plan.tasks.find((t) => t.key === bom.key)).toMatchObject({ unlocks: [order.key], readiness: 'ready' })

    const narrowed = await readProjectPlan(f.proj, f.memberId, { epicId: board.id })
    expect(narrowed.tasks.map((t) => t.key).sort()).toEqual([bom.key, order.key].sort())

    const truncated = await readProjectPlan(f.proj, f.memberId, { limit: 2 })
    expect(truncated.tasks).toHaveLength(2)
    expect(truncated.truncated).toBe(true)
  })

  it('validates changes: unknown refs, other projects, no-ops, repeats and cycles (also two proposed links)', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B' })
    const c = await createTask(f.proj, f.ownerId, { title: 'C' })
    const elsewhere = await createTask(f.other, f.ownerId, { title: 'Other project' })
    await link(b.id, a.id)

    const { proposal, dropped } = await propose([
      { kind: 'add_dependency', task: c.key, needs: b.key, reason: 'C builds on B' }, // kept
      { kind: 'add_dependency', task: a.key, needs: c.key, reason: 'cycle with the one above' }, // A→C→B→A
      { kind: 'add_dependency', task: b.key, needs: a.key, reason: 'already there' },
      { kind: 'add_dependency', task: c.key, needs: b.key, reason: 'repeat' },
      { kind: 'add_dependency', task: c.key, needs: elsewhere.key, reason: 'other project' },
      { kind: 'add_dependency', task: 'VEER-9999', needs: a.key, reason: 'unknown' },
      { kind: 'remove_dependency', task: c.key, needs: a.key, reason: 'not linked' },
      { kind: 'risk', task: a.key, reason: 'Nobody owns it', text: 'No owner' }, // kept
      { kind: 'rename', task: a.key, reason: 'x' },
      { kind: 'risk', task: a.key, reason: '' },
    ])
    expect(proposal.changes.map((change) => change.kind)).toEqual(['add_dependency', 'risk'])
    expect(proposal.changes[0]).toMatchObject({ id: 'c1', state: 'open', task: { key: c.key }, needs: { key: b.key } })
    expect(proposal.tasksRead).toBe(3)
    expect(dropped.map((item) => item.index)).toEqual([1, 2, 3, 4, 5, 6, 8, 9])
    expect(dropped.find((item) => item.index === 1)!.message).toMatch(/cannot need/)
    expect(dropped.find((item) => item.index === 2)!.message).toMatch(/already needs/)
    expect(dropped.find((item) => item.index === 4)!.message).toMatch(/not a task of this project/)

    // Nothing was written by the dry run.
    const links = await db.select().from(taskDependency).where(eq(taskDependency.taskId, c.id))
    expect(links).toHaveLength(0)

    const refusal = errorOf(await caught(propose([{ kind: 'risk', task: 'VEER-9999', reason: 'x' }])))
    expect(refusal?.code).toBe('NO_VALID_CHANGES')
    expect(refusal?.details?.dropped).toHaveLength(1)
  })

  it('validates areas and nesting', async () => {
    const [hw, fw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const top = await createEpic(f.proj, f.ownerId, { title: 'Top', areaId: hw!.id })
    const child = await createEpic(f.proj, f.ownerId, { title: 'Child', parentEpicId: top.id })
    const solo = await createEpic(f.proj, f.ownerId, { title: 'Solo' })
    const t = await createTask(f.proj, f.ownerId, { title: 'In top', epicId: top.id })

    const { proposal, dropped } = await propose([
      { kind: 'set_area', task: t.key, area: 'hardware', reason: 'inherited already' },
      { kind: 'set_area', task: t.key, area: 'Firmware', reason: 'firmware work' }, // kept
      { kind: 'set_area', epic: solo.key, area: 'Optics', reason: 'unknown area' },
      { kind: 'set_area', task: t.key, epic: solo.key, area: 'Firmware', reason: 'both' },
      { kind: 'set_parent_epic', epic: top.key, parent: solo.key, reason: 'top has children' },
      { kind: 'set_parent_epic', epic: solo.key, parent: child.key, reason: 'child is nested' },
      { kind: 'set_parent_epic', epic: solo.key, parent: top.key, reason: 'belongs under top' }, // kept
      { kind: 'set_parent_epic', task: t.key, parent: solo.key, reason: 'move it' }, // kept
      { kind: 'missing_tasks', epic: top.key, titles: ['BOM', ' ', 'BOM', 'EMC test'], reason: 'Missing' }, // kept
      { kind: 'similar_tasks', a: t.key, b: t.key, reason: 'same' },
    ])
    expect(proposal.changes.map((change) => change.kind)).toEqual([
      'set_area',
      'set_parent_epic',
      'set_parent_epic',
      'missing_tasks',
    ])
    expect(proposal.changes[0]).toMatchObject({ areaId: fw!.id, area: { name: 'Firmware' } })
    expect(proposal.changes[3]).toMatchObject({ titles: ['BOM', 'EMC test'], epic: { key: top.key } })
    expect(dropped.map((item) => item.index)).toEqual([0, 2, 3, 4, 5, 9])
  })

  it('applies ticked changes through the services, keeps refused ones open, and settles the proposal', async () => {
    const [hw, fw] = await addDefaultAreas(f.proj.id, f.ownerId)
    const top = await createEpic(f.proj, f.ownerId, { title: 'Top', areaId: hw!.id })
    const solo = await createEpic(f.proj, f.ownerId, { title: 'Solo' })
    const a = await createTask(f.proj, f.ownerId, { title: 'A', epicId: top.id })
    const b = await createTask(f.proj, f.ownerId, { title: 'B', epicId: top.id })
    const c = await createTask(f.proj, f.ownerId, { title: 'C' })

    const { proposal } = await propose([
      { kind: 'add_dependency', task: b.key, needs: a.key, reason: 'B after A' },
      { kind: 'set_area', task: b.key, area: 'Firmware', reason: 'firmware' },
      { kind: 'set_parent_epic', task: c.key, parent: top.key, reason: 'part of top' },
      { kind: 'set_area', epic: solo.key, area: 'Hardware', reason: 'hardware' },
      { kind: 'add_dependency', task: c.key, needs: b.key, reason: 'C after B' },
      { kind: 'risk', task: a.key, text: 'No owner', reason: 'Nobody on it' },
    ])
    const id = (n: number) => proposal.changes[n]!.id

    // Meanwhile someone links A to need C: C needs B now closes a cycle (C → B → A → C).
    await link(a.id, c.id)
    const first = await applyPlanProposal(f.proj.id, f.orgId, proposal.id, f.memberId, [
      id(0),
      id(1),
      id(2),
      id(3),
      id(4),
      id(5),
    ])
    expect(first.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
      'refused',
      'skipped',
    ])
    expect(first.results[4]!.error).toMatch(/cannot need/)
    const after = await getTask(f.proj.id, b.id)
    expect(after!.needs.map((ref) => ref.key)).toEqual([a.key])
    expect(after!.area).toMatchObject({ id: fw!.id, inherited: null })
    expect((await getTask(f.proj.id, c.id))!.epicId).toBe(top.id)
    expect((await getEpic(f.proj.id, solo.id))!.areaId).toBe(hw!.id)
    expect(first.proposal.status).toBe('open')
    expect(first.proposal.changes[4]).toMatchObject({ state: 'open', error: expect.stringMatching(/cannot need/) })

    // Applying again skips what is done.
    const again = await applyPlanProposal(f.proj.id, f.orgId, proposal.id, f.memberId, [id(0)])
    expect(again.results[0]).toMatchObject({ outcome: 'skipped' })

    // Dismissing the rest settles it as applied.
    const settled = await dismissPlanProposal(f.proj.id, proposal.id)
    expect(settled.status).toBe('applied')
    expect(settled.changes.map((change) => change.state)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
      'dismissed',
      'dismissed',
    ])
    expect(await listPlanProposals(f.proj.id)).toHaveLength(0)
    expect(await listPlanProposals(f.proj.id, { status: 'all' })).toHaveLength(1)
  })

  it('marks changes naming a deleted task stale, refuses to apply them, and dismisses one change at a time', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B' })
    const { proposal } = await propose([
      { kind: 'add_dependency', task: b.key, needs: a.key, reason: 'B after A' },
      { kind: 'similar_tasks', a: a.key, b: b.key, reason: 'Look alike' },
    ])
    await softDeleteTask(f.proj.id, a.id, f.ownerId)
    const [listed] = await listPlanProposals(f.proj.id)
    expect(listed!.changes[0]).toMatchObject({ stale: true, needs: null })
    const applied = await applyPlanProposal(f.proj.id, f.orgId, proposal.id, f.memberId, [proposal.changes[0]!.id])
    expect(applied.results[0]).toMatchObject({ outcome: 'refused', error: 'A task or epic it names is gone' })
    const one = await dismissPlanProposal(f.proj.id, proposal.id, [proposal.changes[1]!.id])
    expect(one.changes.map((change) => change.state)).toEqual(['open', 'dismissed'])
    expect(one.status).toBe('open')
    const all = await dismissPlanProposal(f.proj.id, proposal.id)
    expect(all.status).toBe('dismissed')
    // Another project's proposal id is not found here.
    expect(errorOf(await caught(dismissPlanProposal(f.other.id, proposal.id)))?.code).toBe('NOT_FOUND')
  })

  it('caps open proposals per project', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    for (let n = 0; n < PLAN_OPEN_PROPOSALS_MAX; n++) {
      await propose([{ kind: 'risk', task: a.key, text: `Risk ${n}`, reason: 'x' }])
    }
    expect(errorOf(await caught(propose([{ kind: 'risk', task: a.key, text: 'one more', reason: 'x' }])))?.code).toBe(
      'PLAN_PROPOSAL_LIMIT'
    )
  })

  it('generates with the workspace key: input with cut descriptions, validated answer, older AI proposals replaced', async () => {
    const a = await createTask(f.proj, f.ownerId, {
      title: 'Write the BOM',
      description: `Long ${'x'.repeat(400)}`,
      status: 'todo',
    })
    const b = await createTask(f.proj, f.ownerId, { title: 'Order parts' })
    let seen = ''
    const call = (async (_org: string, request: { input: string; schemaName: string }) => {
      seen = request.input
      return {
        data: {
          changes: [
            { kind: 'add_dependency', task: b.key, needs: a.key, reason: 'Parts come from the BOM' },
            { kind: 'add_dependency', task: 'NOPE-1', needs: a.key, reason: 'invented' },
          ],
        },
        provider: 'anthropic',
        model: 'm',
        usage: { inputTokens: 1, outputTokens: 1 },
      }
    }) as never
    const first = await generatePlanProposal(f.proj, f.memberId, { call })
    expect(first.proposal?.source).toBe('ai')
    expect(first.proposal?.changes).toHaveLength(1)
    expect(first.dropped).toBe(1)
    expect(first.tasksRead).toBe(2)
    expect(seen).toContain(`${a.key} | todo/ready`)
    expect(seen).toContain(`    Long ${'x'.repeat(155)}`)
    expect(seen).not.toContain('x'.repeat(200))

    const second = await generatePlanProposal(f.proj, f.memberId, { call })
    const open = await listPlanProposals(f.proj.id)
    expect(open.map((p) => p.id)).toEqual([second.proposal!.id])
    const [old] = await db
      .select()
      .from(taskPlanProposal)
      .where(and(eq(taskPlanProposal.id, first.proposal!.id)))
    expect(old!.status).toBe('dismissed')

    // No valid suggestion: nothing stored.
    const empty = (async () => ({ data: { changes: [] }, provider: 'anthropic', model: 'm', usage: {} })) as never
    expect((await generatePlanProposal(f.proj, f.memberId, { call: empty })).proposal).toBeNull()

    // A provider that does not answer in time: 504 PLAN_TIMEOUT.
    const slow = ((_: string, request: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) =>
        request.signal.addEventListener('abort', () => reject(new Error('aborted')))
      )) as never
    const timeout = await caught(generatePlanProposal(f.proj, f.memberId, { call: slow, timeoutMs: 50 }))
    expect(errorOf(timeout)?.code).toBe('PLAN_TIMEOUT')
  })

  it('builds the model input within the cap, dropping descriptions first', async () => {
    await createTask(f.proj, f.ownerId, { title: 'Only task', description: 'Some words here' })
    const plan = await readProjectPlan(f.proj, f.ownerId)
    const full = buildPlanInput(plan)
    expect(full).toContain('    Some words here')
    const small = buildPlanInput(plan, { max: full.length - 1 })
    expect(small).not.toContain('Some words here')
    expect(small).toContain('Only task')
  })

  it('says truncated when done tasks are left out at the limit, and cuts the model input at whole lines', async () => {
    await createTask(f.proj, f.ownerId, { title: 'Open one', status: 'todo' })
    await createTask(f.proj, f.ownerId, { title: 'Open two', status: 'todo' })
    await createTask(f.proj, f.ownerId, { title: 'Done one', status: 'done' })
    const plan = await readProjectPlan(f.proj, f.ownerId, { limit: 2 })
    expect(plan.counts).toEqual({ tasks: 2, open: 2, done: 0 })
    expect(plan.truncated).toBe(true)

    const all = await readProjectPlan(f.proj, f.ownerId)
    const bare = buildPlanInput(all, { max: 1 }).split('\n')
    // Only whole lines: the head and no task line that would not fit.
    expect(bare.at(-1)).toBe('Tasks (3, more not shown):')
    const cut = buildPlanInput(all, { max: buildPlanInput(all, { max: 1 }).length + all.outline[0]!.length + 3 })
    expect(cut.split('\n').at(-1)).toBe(all.outline[0])
  })

  it('refuses Plan with AI before asking the provider when the project is at the open cap', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    for (let n = 0; n < PLAN_OPEN_PROPOSALS_MAX; n++) {
      await propose([{ kind: 'risk', task: a.key, text: `Risk ${n}`, reason: 'x' }])
    }
    let asked = false
    const call = (async () => {
      asked = true
      return { data: { changes: [] }, provider: 'anthropic', model: 'm', usage: {} }
    }) as never
    expect(errorOf(await caught(generatePlanProposal(f.proj, f.memberId, { call })))?.code).toBe('PLAN_PROPOSAL_LIMIT')
    expect(asked).toBe(false)
  })

  it('does not ask the provider for a caller that already went away', async () => {
    await createTask(f.proj, f.ownerId, { title: 'A' })
    const gone = new AbortController()
    gone.abort()
    let signalAborted: boolean | undefined
    const call = (async (_org: string, request: { signal: AbortSignal }) => {
      signalAborted = request.signal.aborted
      throw new Error('aborted')
    }) as never
    await caught(generatePlanProposal(f.proj, f.memberId, { call, signal: gone.signal }))
    expect(signalAborted).toBe(true)
  })

  it('refuses dependency proposals the proposer cannot make (an outsider sees no tasks)', async () => {
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    const b = await createTask(f.proj, f.ownerId, { title: 'B' })
    const refusal = errorOf(
      await caught(propose([{ kind: 'add_dependency', task: b.key, needs: a.key, reason: 'x' }], f.outsiderId))
    )
    expect(refusal?.code).toBe('NO_VALID_CHANGES')
  })

  it('notifies the project admins of a proposal, once per unread burst, honouring taskPlanSuggestions (#289)', async () => {
    const plans = () =>
      db
        .select()
        .from(notification)
        .where(and(eq(notification.type, 'task_plan_proposed'), eq(notification.projectId, f.proj.id)))
    await db.delete(notification).where(eq(notification.projectId, f.proj.id))
    const a = await createTask(f.proj, f.ownerId, { title: 'A' })
    await propose([{ kind: 'risk', task: a.key, reason: 'Nobody owns it', text: 'No owner' }])
    const sent = await plans()
    // The owner administers the project; the member proposed it (and is not an admin).
    expect(sent.map((row) => row.userId)).toEqual([f.ownerId])
    expect(sent[0]).toMatchObject({ actorUserId: f.memberId, link: planPanelLink(f.proj.id) })
    expect(sent[0]!.body).toMatch(/proposed 1 change/)

    // A burst: the owner still has it unread, so the next proposal adds nothing.
    await propose([{ kind: 'risk', task: a.key, reason: 'Late', text: 'Late parts' }])
    expect(await plans()).toHaveLength(1)

    // Read: the next one is told again, also when the admin's own agent (their key) proposed it.
    await db.update(notification).set({ isRead: true }).where(eq(notification.projectId, f.proj.id))
    await propose([{ kind: 'risk', task: a.key, reason: 'Own agent', text: 'Own agent' }], f.ownerId)
    expect(await plans()).toHaveLength(2)

    // The switch off: nothing.
    await db.delete(notification).where(eq(notification.projectId, f.proj.id))
    await db
      .update(user)
      .set({ settings: { notificationPreferences: { taskPlanSuggestions: false } } })
      .where(eq(user.id, f.ownerId))
    try {
      await propose([{ kind: 'risk', task: a.key, reason: 'Again', text: 'Again' }])
      expect(await plans()).toHaveLength(0)
    } finally {
      await db.update(user).set({ settings: null }).where(eq(user.id, f.ownerId))
    }
  })
})
