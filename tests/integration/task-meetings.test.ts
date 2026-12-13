import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { task, taskActivity } from '../../server/database/schema/tasks'
import { taskMeeting } from '../../server/database/schema/task-meetings'
import { runTaskBulk } from '../../server/services/tasks/bulk'
import {
  endMeeting,
  getMeetingSettings,
  listMeetings,
  meetingAgendaPreview,
  meetingSummary,
  recordMeetingDecision,
  saveMeetingSettings,
  startMeeting,
  undoMeetingDecision,
} from '../../server/services/tasks/meetings'
import { createTask, updateTask } from '../../server/services/tasks/tasks'
import { buildMeetingAgenda } from '../../server/services/tasks/meeting-agenda'
import { applyTaskDependencyChanges } from '../../server/services/tasks/dependencies'
import { getProjectById, type ProjectRow } from '../../server/utils/project-access'
import { taskFixture } from './task-fixtures'

const discord = vi.hoisted(() => ({ queueDiscordEvent: vi.fn() }))
vi.mock('../../server/services/discord', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queueDiscordEvent: discord.queueDiscordEvent,
}))
// A test can hold task writes (`bulkGate.hold`) to race a decision with End.
const bulkGate = vi.hoisted(() => ({ hold: null as null | (() => Promise<void>) }))
vi.mock('../../server/services/tasks/bulk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/services/tasks/bulk')>()
  return {
    ...actual,
    runTaskBulk: async (...args: Parameters<typeof actual.runTaskBulk>) => {
      if (bulkGate.hold) await bulkGate.hold()
      return actual.runTaskBulk(...args)
    },
  }
})
vi.mock('../../server/utils/notifications', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notifyProjectMembers: vi.fn(async () => [] as string[]),
}))

const f = taskFixture('task_meeting')
const actor = { id: f.ownerId, name: 'Owner' }
const DAY = 86_400_000

async function age(taskId: string, fields: Partial<typeof task.$inferInsert>) {
  await db.update(task).set(fields).where(eq(task.id, taskId))
}

describe('meeting mode (real Postgres)', () => {
  let proj: ProjectRow
  beforeAll(async () => {
    await f.setup()
    proj = (await getProjectById(f.proj.id))!
  })
  afterAll(() => f.teardown())
  beforeEach(() => discord.queueDiscordEvent.mockClear())

  it('keeps settings with defaults until an admin saves them', async () => {
    expect(await getMeetingSettings(proj)).toMatchObject({ name: 'Veerify weekly', weekday: 1, configured: false })
    const saved = await saveMeetingSettings(proj, f.ownerId, {
      name: 'Team sync',
      weekday: 5,
      time: '10:00',
      timeZone: 'Europe/Oslo',
    })
    expect(saved).toMatchObject({ name: 'Team sync', weekday: 5, time: '10:00', configured: true })
  })

  it('builds the agenda, writes decisions, undoes them and sends the recap once', async () => {
    const now = Date.now()
    const win = await createTask(proj, f.ownerId, { title: 'Shipped thing', status: 'done' })
    const overdue = await createTask(proj, f.ownerId, { title: 'Late one', dueDate: '2020-01-01' })
    const slow = await createTask(proj, f.ownerId, {
      title: 'Slow one',
      status: 'in_progress',
      assigneeIds: [f.memberId],
    })
    await age(slow.id, { createdAt: new Date(now - 20 * DAY) })
    await db.delete(taskActivity).where(eq(taskActivity.taskId, slow.id))
    const unowned = await createTask(proj, f.ownerId, { title: 'Nobody on it', status: 'todo' })
    const fresh = await createTask(proj, f.ownerId, { title: 'Brand new', status: 'backlog' })
    const other = await createTask(f.other, f.ownerId, { title: 'Other project', status: 'todo' })

    const summary = await meetingAgendaPreview(proj)
    expect(summary.counts).toMatchObject({ wins: 1, stuck: 2, unowned: 1 })
    expect(summary.agenda.new).toContain(fresh.id)
    expect(summary.agenda.new).not.toContain(unowned.id)
    expect(summary.agenda.unowned).not.toContain(other.id)
    const stuck = new Map(summary.agenda.stuck.map((entry) => [entry.taskId, entry.reasons[0].kind]))
    expect(stuck.get(overdue.id)).toBe('overdue')
    expect(stuck.get(slow.id)).toBe('slow')
    expect(summary.agenda.wins).toEqual([win.id])

    const { view, resumed } = await startMeeting(proj, actor)
    expect(resumed).toBe(false)
    expect(view.meeting.name).toBe('Team sync')
    expect(view.meeting.progress.total).toBe(summary.counts.cards)
    // A second start joins the same meeting.
    const again = await startMeeting(proj, { id: f.memberId, name: 'Member' })
    expect(again.resumed).toBe(true)
    expect(again.view.meeting.id).toBe(view.meeting.id)
    const meetingId = view.meeting.id

    // Ready, nobody on it: the member takes it.
    const took = await recordMeetingDecision(proj, meetingId, actor, {
      step: 'unowned',
      action: 'change',
      taskId: unowned.id,
      patch: { assigneeIds: [f.memberId] },
    })
    expect(took.decision.who).toBe(f.memberId)
    expect(took.decision.text).toMatch(/takes it/)
    expect(took.decision.items[0].before).toEqual({ assigneeIds: [] })
    expect(took.view.meeting.progress.decided).toBe(1)

    // A note changes nothing.
    await recordMeetingDecision(proj, meetingId, actor, {
      step: 'stuck',
      action: 'note',
      taskId: slow.id,
      note: 'on_track',
    })

    // New date for the overdue task, then Undo puts the old date back.
    const moved = await recordMeetingDecision(proj, meetingId, actor, {
      step: 'stuck',
      action: 'change',
      taskId: overdue.id,
      patch: { dueDate: '2099-01-01' },
    })
    expect((await db.select().from(task).where(eq(task.id, overdue.id)))[0].dueDate).toBe('2099-01-01')
    const undone = await undoMeetingDecision(proj, meetingId, moved.decision.id, actor)
    expect(undone.failed).toEqual([])
    expect(undone.decision.undoneAt).not.toBeNull()
    expect((await db.select().from(task).where(eq(task.id, overdue.id)))[0].dueDate).toBe('2020-01-01')
    await expect(undoMeetingDecision(proj, meetingId, moved.decision.id, actor)).rejects.toMatchObject({
      statusCode: 409,
    })

    // A decision on a task as the screen showed it before someone changed it: 409.
    await expect(
      recordMeetingDecision(proj, meetingId, actor, {
        step: 'stuck',
        action: 'change',
        taskId: overdue.id,
        patch: { status: 'backlog' },
        expectUpdatedAt: '2020-01-01T00:00:00.000Z',
      })
    ).rejects.toMatchObject({ statusCode: 409 })

    // One card of a board sort can be undone alone.
    const extra = await createTask(proj, f.ownerId, { title: 'Another new one' })
    const pair = await recordMeetingDecision(proj, meetingId, actor, {
      step: 'new',
      action: 'sort',
      items: [
        { taskId: extra.id, patch: { priority: 'low' } },
        { taskId: slow.id, patch: { priority: 'low' } },
      ],
    })
    const one = await undoMeetingDecision(proj, meetingId, pair.decision.id, actor, { taskId: extra.id })
    expect(one.decision.undoneAt).toBeNull()
    expect(one.decision.items.find((i) => i.taskId === extra.id)?.undone).toBe(true)
    expect((await db.select().from(task).where(eq(task.id, extra.id)))[0].priority).toBe('none')
    expect((await db.select().from(task).where(eq(task.id, slow.id)))[0].priority).toBe('low')
    await undoMeetingDecision(proj, meetingId, pair.decision.id, actor)

    // The sort board's result is one decision.
    const sorted = await recordMeetingDecision(proj, meetingId, actor, {
      step: 'new',
      action: 'sort',
      items: [{ taskId: fresh.id, patch: { priority: 'high', status: 'todo' } }],
    })
    expect(sorted.decision.kind).toBe('sort')
    // Undo refuses a task changed since the decision.
    await runTaskBulk(actor, {
      action: 'update',
      items: [{ projectId: proj.id, taskId: fresh.id, patch: { priority: 'low' } }],
    })
    await expect(undoMeetingDecision(proj, meetingId, sorted.decision.id, actor)).rejects.toMatchObject({
      statusCode: 409,
    })

    // Nothing to change, a task of another project, an old task logged as created: refused.
    await expect(
      recordMeetingDecision(proj, meetingId, actor, {
        step: 'unowned',
        action: 'change',
        taskId: unowned.id,
        patch: { assigneeIds: [f.memberId] },
      })
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      recordMeetingDecision(proj, meetingId, actor, { step: 'stuck', action: 'note', taskId: other.id, note: 'keep' })
    ).rejects.toMatchObject({ statusCode: 404 })
    await age(win.id, { createdAt: new Date(now - 2 * DAY) })
    await expect(
      recordMeetingDecision(proj, meetingId, actor, { step: 'missing', action: 'create', taskId: win.id })
    ).rejects.toMatchObject({ statusCode: 400 })

    // A task made during the meeting is logged; Undo deletes it.
    const made = await createTask(proj, f.ownerId, { title: 'Thought of it now' })
    const created = await recordMeetingDecision(proj, meetingId, actor, {
      step: 'missing',
      action: 'create',
      taskId: made.id,
    })
    expect(created.decision.text).toContain('Thought of it now')
    await undoMeetingDecision(proj, meetingId, created.decision.id, actor)
    expect((await db.select().from(task).where(eq(task.id, made.id)))[0].deletedAt).not.toBeNull()

    // A created task someone changed since is not deleted by Undo; one made by someone else cannot be logged.
    const kept = await createTask(proj, f.ownerId, { title: 'Worked on already' })
    const keptDecision = await recordMeetingDecision(proj, meetingId, actor, {
      step: 'missing',
      action: 'create',
      taskId: kept.id,
    })
    await runTaskBulk(actor, {
      action: 'update',
      items: [{ projectId: proj.id, taskId: kept.id, patch: { priority: 'high' } }],
    })
    await expect(undoMeetingDecision(proj, meetingId, keptDecision.decision.id, actor)).rejects.toMatchObject({
      statusCode: 409,
    })
    expect((await db.select().from(task).where(eq(task.id, kept.id)))[0].deletedAt).toBeNull()
    const theirs = await createTask(proj, f.memberId, { title: 'Made by the member' })
    await expect(
      recordMeetingDecision(proj, meetingId, actor, { step: 'missing', action: 'create', taskId: theirs.id })
    ).rejects.toMatchObject({ statusCode: 400 })

    const ended = await endMeeting(proj, meetingId)
    expect(ended.ended).toBe(true)
    expect(discord.queueDiscordEvent).toHaveBeenCalledTimes(1)
    const [projectId, event] = discord.queueDiscordEvent.mock.calls[0]
    expect(projectId).toBe(proj.id)
    expect(event).toMatchObject({ type: 'meeting_recap', meeting: { id: meetingId, name: 'Team sync' } })
    const groups = event.recap.groups as { name: string; lines: string[] }[]
    expect(groups.map((group) => group.name)).toEqual([f.memberId, 'Team'])
    expect(event.recap.wins).toBe(1)

    // Ending twice sends nothing; decisions after the end are refused.
    expect((await endMeeting(proj, meetingId)).ended).toBe(false)
    expect(discord.queueDiscordEvent).toHaveBeenCalledTimes(1)
    await expect(
      recordMeetingDecision(proj, meetingId, actor, { step: 'stuck', action: 'note', taskId: slow.id, note: 'keep' })
    ).rejects.toMatchObject({ statusCode: 409 })

    // History, and the next meeting starts where this one ended.
    const history = await listMeetings(proj)
    expect(history.meetings.map((m) => m.id)).toEqual([meetingId])
    const next = await meetingSummary(proj)
    expect(next.last?.id).toBe(meetingId)
    expect(next.counts.wins).toBe(0)
  })

  it('a decision still writing when the meeting ends is in the recap, which waits for it (#281)', async () => {
    const t = await createTask(proj, f.ownerId, { title: 'Decided at the end', status: 'todo' })
    const { view } = await startMeeting(proj, actor)
    const meetingId = view.meeting.id
    let entered!: () => void
    const writing = new Promise<void>((resolve) => (entered = resolve))
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    bulkGate.hold = async () => {
      entered()
      await released
    }
    try {
      const deciding = recordMeetingDecision(proj, meetingId, actor, {
        step: 'unowned',
        action: 'change',
        taskId: t.id,
        patch: { assigneeIds: [f.memberId] },
      })
      await writing
      // End while the decision writes its task: the meeting ends, the recap waits (and so does End's answer).
      const ending = endMeeting(proj, meetingId)
      await vi.waitFor(async () => {
        const [current] = await db.select().from(taskMeeting).where(eq(taskMeeting.id, meetingId))
        expect(current.endedAt).not.toBeNull()
      })
      expect(discord.queueDiscordEvent).not.toHaveBeenCalled()
      release()
      const decided = await deciding
      expect(decided.decision.who).toBe(f.memberId)
      const endedView = await ending
      expect(endedView.ended).toBe(true)
      // End's screen shows the same recap that went to Discord.
      expect(endedView.view.meeting.decisions).toHaveLength(1)
    } finally {
      bulkGate.hold = null
    }
    expect(discord.queueDiscordEvent).toHaveBeenCalledTimes(1)
    const [, event] = discord.queueDiscordEvent.mock.calls[0]
    expect(event).toMatchObject({ type: 'meeting_recap', meeting: { id: meetingId } })
    const lines = (event.recap.groups as { lines: string[] }[]).flatMap((group) => group.lines)
    expect(lines.join('\n')).toContain(`${t.key}:`)
    const [row] = await db.select().from(taskMeeting).where(eq(taskMeeting.id, meetingId))
    expect(row.inFlight).toEqual([])
    expect(row.decisions).toHaveLength(1)
  })

  it('a decision that fails releases its slot; an entry left by a crash does not hold the recap', async () => {
    const { view } = await startMeeting(proj, actor)
    const meetingId = view.meeting.id
    await expect(
      recordMeetingDecision(proj, meetingId, actor, {
        step: 'unowned',
        action: 'change',
        taskId: 'no-such-task',
        patch: { assigneeIds: [f.memberId] },
      })
    ).rejects.toMatchObject({ statusCode: 404 })
    const [afterFailure] = await db.select().from(taskMeeting).where(eq(taskMeeting.id, meetingId))
    expect(afterFailure.inFlight).toEqual([])
    // A crash left an entry behind long ago: End does not wait for it.
    await db
      .update(taskMeeting)
      .set({ inFlight: [{ id: 'lost', at: new Date(Date.now() - 10 * 60_000).toISOString() }] })
      .where(eq(taskMeeting.id, meetingId))
    expect((await endMeeting(proj, meetingId)).ended).toBe(true)
    expect(discord.queueDiscordEvent).toHaveBeenCalledTimes(1)
  })

  it('a recap held back for a decision that never finished goes out with the next summary, once', async () => {
    const { view } = await startMeeting(proj, actor)
    const meetingId = view.meeting.id
    await db
      .update(taskMeeting)
      .set({ inFlight: [{ id: 'crashed', at: new Date().toISOString() }] })
      .where(eq(taskMeeting.id, meetingId))
    expect((await endMeeting(proj, meetingId)).ended).toBe(true)
    expect(discord.queueDiscordEvent).not.toHaveBeenCalled()
    // Not yet stale: still waiting.
    await meetingSummary(proj)
    expect(discord.queueDiscordEvent).not.toHaveBeenCalled()
    await db
      .update(taskMeeting)
      .set({ inFlight: [{ id: 'crashed', at: new Date(Date.now() - 1000).toISOString() }] })
      .where(eq(taskMeeting.id, meetingId))
    await meetingSummary(proj, { now: new Date(Date.now() + 5 * 60_000) })
    await meetingSummary(proj, { now: new Date(Date.now() + 5 * 60_000) })
    expect(discord.queueDiscordEvent).toHaveBeenCalledTimes(1)
    const [row] = await db.select().from(taskMeeting).where(eq(taskMeeting.id, meetingId))
    expect(row.inFlight).toEqual([])
  })

  it('puts Waiting and Blocked tasks on Stuck and offers only Ready ones nobody is on (#287)', async () => {
    const needed = await createTask(proj, f.ownerId, { title: 'Needed first', assigneeIds: [f.memberId] })
    const blocked = await createTask(proj, f.ownerId, { title: 'Blocked one', status: 'todo' })
    const ready = await createTask(proj, f.ownerId, { title: 'Ready one', status: 'todo' })
    const parked = await createTask(proj, f.ownerId, { title: 'Parked one', assigneeIds: [f.memberId] })
    const elsewhere = await createTask(f.other, f.ownerId, { title: 'Other project need' })
    await applyTaskDependencyChanges(f.ownerId, [
      { action: 'add', taskId: blocked.id, needsTaskId: needed.id },
      { action: 'add', taskId: blocked.id, needsTaskId: elsewhere.id },
    ])
    await updateTask(proj.id, parked.id, f.ownerId, { status: 'waiting', waitingReason: 'Supplier' })

    const now = new Date()
    const agenda = await buildMeetingAgenda(proj.id, {
      since: new Date(now.getTime() - 7 * DAY),
      now,
      today: now.toISOString().slice(0, 10),
    })
    const reasons = (id: string) => agenda.stuck.find((entry) => entry.taskId === id)?.reasons
    expect(reasons(blocked.id)).toEqual([{ kind: 'blocked', since: null, text: `${needed.key} and 1 more` }])
    expect(reasons(parked.id)).toEqual([{ kind: 'waiting', since: expect.any(String), text: 'Supplier' }])
    expect(agenda.unowned).toContain(ready.id)
    expect(agenda.unowned).not.toContain(blocked.id)
    expect(agenda.stuck.findIndex((entry) => entry.taskId === blocked.id)).toBeLessThan(
      agenda.stuck.findIndex((entry) => entry.taskId === parked.id)
    )
  })

  it('closes a stale open meeting quietly when the next one starts', async () => {
    const { view } = await startMeeting(proj, actor)
    await db
      .update(taskMeeting)
      .set({ startedAt: new Date(Date.now() - 13 * 3_600_000) })
      .where(eq(taskMeeting.id, view.meeting.id))
    const fresh = await startMeeting(proj, actor)
    expect(fresh.resumed).toBe(false)
    expect(fresh.view.meeting.id).not.toBe(view.meeting.id)
    const [old] = await db.select().from(taskMeeting).where(eq(taskMeeting.id, view.meeting.id))
    expect(old.endedAt).not.toBeNull()
    expect(discord.queueDiscordEvent).not.toHaveBeenCalled()
    await endMeeting(proj, fresh.view.meeting.id)
  })
})
