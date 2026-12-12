import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { db } from '../../server/database/drizzle'
import { feedback, feedbackComment, project } from '../../server/database/schema/feedback'
import { agentHandoff, agentWebhook } from '../../server/database/schema/oauth'
import { taskActivity } from '../../server/database/schema/tasks'
import { createConnectionMcpServer, runConnectionTool } from '../../server/mcp/connection/server'
import { connectionTools } from '../../server/mcp/connection/tools'
import type { ConnectionContext } from '../../server/mcp/connection/context'
import { revokeConnectedApp } from '../../server/services/oauth/flow'
import { saveAgentWebhook, setHandoffSenderForTests, verifyHandoffSignature } from '../../server/services/agent-handoff'
import { addDefaultAreas } from '../../server/services/tasks/areas'
import { createLabel } from '../../server/services/tasks/labels'
import { setDayPicks } from '../../server/services/tasks/day-picks'
import { createPersonalTask, createTask } from '../../server/services/tasks/tasks'
import { taskFixture } from './task-fixtures'
import { cleanupClients, connect } from './oauth-helpers'

const f = taskFixture('mcp_conn')
const feedbackIds = { plain: randomUUID(), inbox: randomUUID(), other: randomUUID() }
const ALL = ['feedback:read', 'tasks:read', 'tasks:write', 'agents:handoff']

async function call(ctx: ConnectionContext, name: string, args: Record<string, unknown> = {}) {
  const tool = connectionTools.find((t) => t.name === name)!
  const parsed = (await import('zod')).z.object(tool.inputSchema).parse(args)
  const result = await runConnectionTool(tool, ctx, parsed)
  const body = JSON.parse((result.content[0] as { text: string }).text)
  return { isError: Boolean(result.isError), body, meta: result._meta }
}

async function expectToolError(ctx: ConnectionContext, name: string, args: Record<string, unknown>, code: string) {
  const result = await call(ctx, name, args)
  expect(result.isError, JSON.stringify(result.body)).toBe(true)
  expect(result.body.error.code).toBe(code)
  return result
}

describe('OAuth connection tools (real Postgres)', () => {
  let full: ConnectionContext
  let readOnly: ConnectionContext
  let projTaskKey: string

  beforeAll(async () => {
    await f.setup()
    await db.insert(feedback).values([
      {
        id: feedbackIds.plain,
        projectId: f.proj.id,
        productId: f.productIds.proj,
        title: 'Dark mode please',
        body: 'My eyes',
        authorEmail: 'secret@example.com',
        authorName: 'Ann',
      },
      {
        id: feedbackIds.inbox,
        projectId: f.proj.id,
        productId: f.productIds.proj,
        title: 'Refund for order 12',
        body: 'card ending 4242',
        metadata: { source: 'support_conversation' },
      },
      { id: feedbackIds.other, projectId: f.other.id, productId: f.productIds.other, title: 'Other project idea' },
    ])
    await db
      .insert(feedbackComment)
      .values({ id: randomUUID(), feedbackId: feedbackIds.plain, body: 'Same here', authorName: 'Bob' })
    full = (await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id], includePersonal: true })).ctx
    readOnly = (await connect(f.memberId, { scopes: ['feedback:read', 'tasks:read'], projectIds: [f.proj.id] })).ctx
    const created = await createTask(f.proj, f.ownerId, {
      title: 'Fix the login bug',
      assigneeIds: [f.memberId],
      dueDate: new Date().toISOString().slice(0, 10),
    })
    projTaskKey = created.key
  })

  afterAll(async () => {
    setHandoffSenderForTests(null)
    await db.delete(feedback).where(inArray(feedback.id, Object.values(feedbackIds)))
    await db.delete(agentWebhook).where(eq(agentWebhook.organizationId, f.orgId))
    await f.teardown()
    await cleanupClients()
  })

  afterEach(() => setHandoffSenderForTests(null))

  it('lists only the tools whose scopes were granted', async () => {
    const tools = async (ctx: ConnectionContext) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
      const server = createConnectionMcpServer(ctx)
      await server.connect(serverSide)
      const client = new Client({ name: 't', version: '1' })
      await client.connect(clientSide)
      const listed = (await client.listTools()).tools.map((t) => t.name).sort()
      await client.close()
      return listed
    }
    const granted = connectionTools.filter((t) => t.scopes.every((scope) => ALL.includes(scope)))
    expect(await tools(full)).toEqual(granted.map((t) => t.name).sort())
    expect(await tools(full)).not.toContain('send_reply')
    const limited = await tools(readOnly)
    expect(limited).toContain('list_recent_feedback')
    expect(limited).toContain('list_my_tasks')
    expect(limited).not.toContain('create_task')
    expect(limited).not.toContain('hand_off_to_agent')
    expect(limited).not.toContain('call_api')
  })

  describe('feedback', () => {
    it('lists recent feedback of a granted project with links, masking Inbox items and author emails', async () => {
      const { isError, body } = await call(full, 'list_recent_feedback', { project: f.proj.id })
      expect(isError).toBe(false)
      const titles = body.feedback.map((item: { title: string }) => item.title)
      expect(titles).toContain('Dark mode please')
      expect(titles).toContain('Support request')
      expect(JSON.stringify(body)).not.toContain('Refund')
      expect(JSON.stringify(body)).not.toContain('4242')
      expect(JSON.stringify(body)).not.toContain('secret@example.com')
      const item = body.feedback.find((i: { id: string }) => i.id === feedbackIds.plain)
      expect(item.url).toBe(`https://veerify.test/feedback/${feedbackIds.plain}`)
    })

    it('gets one item with comments', async () => {
      const { body } = await call(full, 'get_feedback', { id: feedbackIds.plain })
      expect(body).toMatchObject({ title: 'Dark mode please', body: 'My eyes', author: 'Ann' })
      expect(body.comments).toEqual([expect.objectContaining({ author: 'Bob', body: 'Same here' })])
      const inbox = await call(full, 'get_feedback', { id: feedbackIds.inbox })
      expect(inbox.body).toMatchObject({ title: 'Support request', body: '', fromInbox: true, comments: [] })
    })

    it('refuses a project outside the grant, by id, slug or item', async () => {
      await expectToolError(full, 'list_recent_feedback', { project: f.other.id }, 'PROJECT_NOT_ALLOWED')
      await expectToolError(full, 'list_recent_feedback', { project: 'no-such-project' }, 'PROJECT_NOT_ALLOWED')
      await expectToolError(full, 'get_feedback', { id: feedbackIds.other }, 'FEEDBACK_NOT_FOUND')
    })

    it('needs feedback:read', async () => {
      const tasksOnly = (await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })).ctx
      const result = await expectToolError(
        tasksOnly,
        'list_recent_feedback',
        { project: f.proj.id },
        'INSUFFICIENT_SCOPE'
      )
      expect(String((result.meta?.['mcp/www_authenticate'] as string[])[0])).toContain('insufficient_scope')
    })
  })

  describe('tasks', () => {
    it('lists my tasks and what is due soon, only in granted spaces', async () => {
      await createTask(f.other, f.ownerId, { title: 'Hidden in other project', assigneeIds: [f.memberId] })
      await createPersonalTask(f.memberId, { title: 'Buy milk' })
      const { body } = await call(full, 'list_my_tasks', {})
      const titles = body.tasks.map((t: { title: string }) => t.title)
      expect(titles).toContain('Fix the login bug')
      expect(titles).toContain('Buy milk')
      expect(titles).not.toContain('Hidden in other project')
      const today = await call(full, 'list_my_tasks', { due: 'today' })
      expect(today.body.tasks.map((t: { key: string }) => t.key)).toEqual([projTaskKey])
      const search = await call(full, 'list_my_tasks', { search: 'MILK' })
      expect(search.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Buy milk'])
      // Personal tasks were not shared with the read-only connection.
      const ro = await call(readOnly, 'list_my_tasks', {})
      expect(ro.body.tasks.map((t: { title: string }) => t.title)).not.toContain('Buy milk')
      await expectToolError(readOnly, 'list_my_tasks', { project: 'personal' }, 'PERSONAL_NOT_ALLOWED')
      await expectToolError(full, 'list_my_tasks', { project: f.other.id }, 'PROJECT_NOT_ALLOWED')
    })

    it("get_my_focus shows only the grant's picks and suggestions", async () => {
      const day = (await call(full, 'get_my_focus', {})).body.day as string
      const add = (d: number) => new Date(Date.parse(`${day}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10)
      const inGrant = await createTask(f.proj, f.ownerId, { title: 'Focus here', status: 'todo' })
      const outside = await createTask(f.other, f.ownerId, { title: 'Focus outside', status: 'todo' })
      const personal = await createPersonalTask(f.memberId, { title: 'Focus personal' })
      await createTask(f.proj, f.ownerId, {
        title: 'Due in grant',
        status: 'todo',
        dueDate: add(1),
        assigneeIds: [f.memberId],
      })
      await createTask(f.other, f.ownerId, {
        title: 'Due outside grant',
        status: 'todo',
        dueDate: add(1),
        assigneeIds: [f.memberId],
      })
      await setDayPicks(f.orgId, f.memberId, day, [inGrant.id, outside.id, personal.id])
      try {
        const got = await call(full, 'get_my_focus', {})
        expect(got.isError).toBe(false)
        expect(got.body.today.map((t: { title: string }) => t.title)).toEqual(['Focus here', 'Focus personal'])
        const suggested = got.body.suggestions.map((t: { title: string }) => t.title)
        expect(suggested).toContain('Due in grant')
        expect(suggested).not.toContain('Due outside grant')
        expect(JSON.stringify(got.body)).not.toContain('Focus outside')
        // Personal tasks not shared: no personal pick.
        const ro = await call(readOnly, 'get_my_focus', {})
        expect(ro.body.today.map((t: { title: string }) => t.title)).toEqual(['Focus here'])
      } finally {
        await setDayPicks(f.orgId, f.memberId, day, [])
      }
    })

    it('creates, updates, comments and sets reminders through the task services', async () => {
      const created = await call(full, 'create_task', { project: f.proj.id, title: 'From the dot', assignToMe: true })
      expect(created.isError).toBe(false)
      const key = created.body.key
      const got = await call(full, 'get_task', { key })
      expect(got.body).toMatchObject({ title: 'From the dot', assignees: [f.memberId], status: 'backlog' })

      const done = await call(full, 'update_task', { key, status: 'done' })
      expect(done.body.status).toBe('done')
      const comment = await call(full, 'add_task_comment', { key, body: 'Finished by the dot' })
      expect(comment.isError).toBe(false)
      const remindAt = new Date(Date.now() + 3600_000).toISOString()
      const reminder = await call(full, 'set_task_reminder', { key, remindAt })
      expect(reminder.isError).toBe(false)
      const after = await call(full, 'get_task', { key })
      expect(after.body.comments.map((c: { body: string }) => c.body)).toContain('Finished by the dot')
      expect(after.body.myReminders).toHaveLength(1)

      const { task } = await import('../../server/database/schema/tasks')
      const [createdRow] = await db
        .select({ id: task.id })
        .from(task)
        .where(and(eq(task.projectId, f.proj.id), eq(task.title, 'From the dot')))
      // This task's own activity only (the database is shared with other tests).
      const kinds = (
        await db.select({ kind: taskActivity.kind }).from(taskActivity).where(eq(taskActivity.taskId, createdRow!.id))
      ).map((r) => r.kind)
      expect(kinds).toContain('status_changed')

      const personal = await call(full, 'create_task', { project: 'personal', title: 'Personal from dot' })
      expect(personal.body.key).toMatch(/^ME-\d+$/)
    })

    it('sets and reads a task area by name (Stage 12G)', async () => {
      const none = await expectToolError(
        full,
        'create_task',
        { project: f.proj.id, title: 'x', area: 'Firmware' },
        'UNKNOWN_AREA'
      )
      expect(none.body.error.message).toMatch(/no areas yet/)
      await addDefaultAreas(f.proj.id, f.ownerId)
      const created = await call(full, 'create_task', {
        project: f.proj.id,
        title: 'Area from the dot',
        area: 'firmware',
      })
      expect(created.isError, JSON.stringify(created.body)).toBe(false)
      const key = created.body.key
      expect((await call(full, 'get_task', { key })).body.area).toEqual({ name: 'Firmware', fromEpic: false })
      const unknown = await expectToolError(full, 'update_task', { key, area: 'Plumbing' }, 'UNKNOWN_AREA')
      expect(unknown.body.error.message).toContain('Hardware')
      const updated = await call(full, 'update_task', { key, area: 'Software' })
      expect(updated.body.area).toBe('Software')
      expect((await call(full, 'update_task', { key, area: null })).body.area).toBeNull()
      await expectToolError(
        full,
        'create_task',
        { project: 'personal', title: 'x', area: 'Software' },
        'VALIDATION_ERROR'
      )
    })

    it('reads and changes a checklist through get_task and update_task', async () => {
      const created = await call(full, 'create_task', { project: f.proj.id, title: 'Checklist from the dot' })
      const key = created.body.key
      const added = await call(full, 'update_task', { key, checklist: { add: ['Write tests', 'Open PR'] } })
      expect(added.body.checklist.map((item: { text: string }) => item.text)).toEqual(['Write tests', 'Open PR'])
      const ticked = await call(full, 'update_task', {
        key,
        checklist: { check: ['write tests'], remove: ['Open PR'] },
      })
      expect(ticked.body.checklist).toEqual([{ id: expect.any(String), text: 'Write tests', done: true }])
      const got = await call(full, 'get_task', { key })
      expect(got.body.checklist).toEqual([{ id: expect.any(String), text: 'Write tests', done: true }])
      // An unknown item changes nothing, not even the other fields of the call.
      await expectToolError(
        full,
        'update_task',
        { key, status: 'done', checklist: { check: ['No such item'] } },
        'CHECKLIST_ITEM_NOT_FOUND'
      )
      expect((await call(full, 'get_task', { key })).body.status).toBe('backlog')
      await expectToolError(readOnly, 'update_task', { key, checklist: { add: ['x'] } }, 'INSUFFICIENT_SCOPE')
    })

    it('a write without tasks:write fails, and so do tasks outside the grant', async () => {
      const result = await expectToolError(
        readOnly,
        'create_task',
        { project: f.proj.id, title: 'Nope' },
        'INSUFFICIENT_SCOPE'
      )
      expect(result.meta).toHaveProperty('mcp/www_authenticate')
      await expectToolError(readOnly, 'update_task', { key: projTaskKey, status: 'done' }, 'INSUFFICIENT_SCOPE')
      await expectToolError(readOnly, 'add_task_comment', { key: projTaskKey, body: 'x' }, 'INSUFFICIENT_SCOPE')
      const other = await createTask(f.other, f.ownerId, { title: 'Out of grant' })
      await expectToolError(full, 'get_task', { key: other.key }, 'TASK_NOT_FOUND')
      await expectToolError(full, 'update_task', { key: other.key, status: 'done' }, 'TASK_NOT_FOUND')
      await expectToolError(full, 'create_task', { project: f.other.id, title: 'x' }, 'PROJECT_NOT_ALLOWED')
      const outsiderPersonal = await createPersonalTask(f.outsiderId, { title: 'Not yours' })
      const mine = await call(full, 'get_task', { key: outsiderPersonal.key })
      // ME-n always means the caller's own personal task, never someone else's.
      if (!mine.isError) expect(mine.body.title).not.toBe('Not yours')
    })

    it('stops when the user loses access to the project, even though the grant still lists it', async () => {
      const restricted = `${f.proj.id}_lost`
      await db.insert(project).values({
        id: restricted,
        organizationId: f.orgId,
        name: 'Lost',
        slug: `lost-${randomUUID()}`,
        settings: { tasksEnabled: true },
      })
      const ctx = (await connect(f.memberId, { scopes: ALL, projectIds: [restricted] })).ctx
      expect((await call(ctx, 'create_task', { project: restricted, title: 'ok' })).isError).toBe(false)
      await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, restricted))
      await expectToolError(ctx, 'create_task', { project: restricted, title: 'no' }, 'PROJECT_NOT_ALLOWED')
      await db
        .update(project)
        .set({ accessMode: 'workspace', settings: { tasksEnabled: false } })
        .where(eq(project.id, restricted))
      await expectToolError(ctx, 'create_task', { project: restricted, title: 'no' }, 'TOOL_OFF')
    })

    it('a revoked grant cannot write', async () => {
      const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
      await revokeConnectedApp(f.memberId, ctx.grant.id)
      await expectToolError(ctx, 'create_task', { project: f.proj.id, title: 'after revoke' }, 'REVOKED')
    })
  })

  describe('agents', () => {
    it('suggests labelled and research tasks with a why', async () => {
      const label = await createLabel(f.proj.id, f.ownerId, { name: 'agent' })
      await createTask(f.proj, f.ownerId, { title: 'Update the pricing page copy', labelIds: [label.id] })
      await createTask(f.proj, f.ownerId, { title: 'Research competitor onboarding' })
      await createTask(f.proj, f.ownerId, { title: 'Research for someone else', assigneeIds: [f.ownerId] })
      const { body } = await call(full, 'suggest_agent_tasks', {})
      const byTitle = Object.fromEntries(body.suggestions.map((s: { title: string; why: string }) => [s.title, s.why]))
      expect(byTitle['Update the pricing page copy']).toBe('Labelled "agent"')
      expect(byTitle['Research competitor onboarding']).toMatch(/research/)
      expect(byTitle['Research for someone else']).toBeUndefined()
      expect(body.suggestions[0].canHandOff).toBe(false)
    })

    it('hands a task to the signed webhook, records activity, and reports failures', async () => {
      await expectToolError(full, 'hand_off_to_agent', { key: projTaskKey }, 'NO_WEBHOOK')
      const { secret } = await saveAgentWebhook(f.orgId, f.ownerId, {
        name: 'T3 Code',
        url: 'https://agent.example/hook',
      })
      const deliveries: { url: string; body: string; headers: Record<string, string> }[] = []
      setHandoffSenderForTests(async (url, init) => {
        deliveries.push({ url, ...init })
        return { status: 202 }
      })
      const ok = await call(full, 'hand_off_to_agent', { key: projTaskKey, note: 'Please fix' })
      expect(ok.isError, JSON.stringify(ok.body)).toBe(false)
      expect(ok.body).toMatchObject({ handedOff: true, agent: 'T3 Code' })
      const [delivery] = deliveries
      expect(delivery!.url).toBe('https://agent.example/hook')
      expect(
        verifyHandoffSignature({
          secret: secret!,
          timestamp: delivery!.headers['x-veerify-timestamp']!,
          body: delivery!.body,
          signature: delivery!.headers['x-veerify-signature']!,
        })
      ).toBe(true)
      const payload = JSON.parse(delivery!.body)
      expect(payload.task).toMatchObject({ key: projTaskKey, title: 'Fix the login bug' })
      expect(payload.note).toBe('Please fix')
      expect(payload.reportBack.url).toContain(`/api/tasks/projects/${f.proj.id}/${projTaskKey}/comments`)

      const taskId = payload.task.id
      const activity = await db
        .select()
        .from(taskActivity)
        .where(and(eq(taskActivity.taskId, taskId), eq(taskActivity.kind, 'handed_to_agent')))
      expect(activity).toHaveLength(1)
      expect(activity[0]!.data).toMatchObject({ agent: 'T3 Code' })

      // The same task again within 5 minutes is refused.
      await expectToolError(full, 'hand_off_to_agent', { key: projTaskKey }, 'TOO_SOON')

      // A failing webhook: the attempt is logged, no activity, the tool says why.
      const other = await createTask(f.proj, f.ownerId, { title: 'Second handoff' })
      setHandoffSenderForTests(async () => ({ status: 500 }))
      const failed = await expectToolError(full, 'hand_off_to_agent', { key: other.key }, 'DELIVERY_FAILED')
      expect(failed.body.error.message).toContain('500')
      const rows = await db.select().from(agentHandoff).where(eq(agentHandoff.taskId, other.id))
      expect(rows).toMatchObject([{ status: 'failed', responseStatus: 500 }])
      const none = await db
        .select()
        .from(taskActivity)
        .where(and(eq(taskActivity.taskId, other.id), eq(taskActivity.kind, 'handed_to_agent')))
      expect(none).toHaveLength(0)

      setHandoffSenderForTests(async () => {
        throw new Error('connect ECONNREFUSED')
      })
      await expectToolError(full, 'hand_off_to_agent', { key: other.key }, 'DELIVERY_FAILED')
    })

    it('needs agents:handoff, and refuses personal tasks', async () => {
      await expectToolError(readOnly, 'hand_off_to_agent', { key: projTaskKey }, 'INSUFFICIENT_SCOPE')
      const personal = await createPersonalTask(f.memberId, { title: 'Personal handoff' })
      await expectToolError(full, 'hand_off_to_agent', { key: personal.key }, 'PERSONAL_TASK')
    })
  })
})
