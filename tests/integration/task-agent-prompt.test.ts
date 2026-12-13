import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createLabel } from '../../server/services/tasks/labels'
import { createEpic } from '../../server/services/tasks/epics'
import { addTaskLink } from '../../server/services/tasks/links'
import { createPersonalTask, createTask, updateTask } from '../../server/services/tasks/tasks'
import { saveAgentWebhook, setHandoffSenderForTests, deleteAgentWebhook } from '../../server/services/agent-handoff'
import { taskFixture } from './task-fixtures'
import { addChecklistItem } from '../../server/services/tasks/checklist'
import { applyTaskDependencyChanges } from '../../server/services/tasks/dependencies'
import { createArea, updateArea } from '../../server/services/tasks/areas'

/** Stage 12C: the agent prompt route and the REST handoff, through the route handlers. */

const state = vi.hoisted(() => ({
  userId: '',
  params: {} as Record<string, string>,
  body: undefined as unknown,
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('createError', (input: Record<string, unknown>) =>
  Object.assign(new Error(String(input.statusMessage)), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async () => ({ user: { id: state.userId, name: 'Alex' } }),
  isCredentialPrincipal: () => true,
}))
vi.mock('../../server/utils/task-realtime', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  publishTasksChanged: vi.fn(async () => undefined),
}))

const promptHandler = (await import('../../server/api/tasks/projects/[projectId]/[taskRef]/agent-prompt.get')).default
const handoffHandler = (await import('../../server/api/tasks/projects/[projectId]/[taskRef]/agent-handoff.post'))
  .default

type Handler = (event: never) => Promise<{ data: any }>
function call(handler: unknown, userId: string, params: Record<string, string>, body?: unknown) {
  state.userId = userId
  state.params = params
  state.body = body
  // task-access reads params through h3 itself, from `event.context.params`.
  return (handler as Handler)({ context: { params } } as never)
}
async function failure(promise: Promise<unknown>) {
  try {
    await promise
    return { status: 200, code: undefined as string | undefined }
  } catch (err) {
    const e = err as { statusCode?: number; data?: { error?: { code?: string } } }
    return { status: e.statusCode ?? 500, code: e.data?.error?.code }
  }
}

const f = taskFixture('task_agent_prompt')

describe('task agent prompt and handoff (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
  })
  afterEach(() => setHandoffSenderForTests(null))
  afterAll(async () => {
    await deleteAgentWebhook(f.orgId)
    await f.teardown()
  })

  it('builds the prompt with epic, labels and links, and says why Start is not offered without a webhook', async () => {
    const epic = await createEpic(f.proj, f.memberId, { title: 'Rev B' })
    const label = await createLabel(f.proj.id, f.memberId, { name: 'firmware' })
    const task = await createTask(f.proj, f.memberId, {
      title: 'Board revision',
      description: 'Update the BOM.',
      epicId: epic.id,
      labelIds: [label.id],
    })
    await addTaskLink(f.proj.id, task.id, f.memberId, { url: 'https://example.com/spec', title: 'Spec' })

    const { data } = await call(promptHandler, f.memberId, { projectId: f.proj.id, taskRef: task.key })
    expect(data.prompt).toContain(`Work on Veerify task ${task.key}: Board revision`)
    expect(data.prompt).toContain(`Project: Veerify. Epic: ${epic.key} Rev B.`)
    expect(data.prompt).toContain('Labels: firmware')
    expect(data.prompt).toContain('Spec: https://example.com/spec')
    expect(data.prompt).toContain(`/api/tasks/projects/${f.proj.id}/${task.key}/comments`)
    expect(data.handoff).toMatchObject({ available: false, reason: 'no_webhook', agentName: null })
    expect(data.handoff.setupUrl).toBe('/workspace?tab=integrations')
    expect(data.lastHandoff).toBeNull()

    // An outsider cannot read it.
    expect((await failure(call(promptHandler, f.outsiderId, { projectId: f.proj.id, taskRef: task.key }))).status).toBe(
      403
    )
    expect(await failure(call(handoffHandler, f.memberId, { projectId: f.proj.id, taskRef: task.key }))).toEqual({
      status: 409,
      code: 'NO_WEBHOOK',
    })
  })

  it('hands off with an edited prompt, then shows who handed it; refuses done and personal tasks', async () => {
    await saveAgentWebhook(f.orgId, f.ownerId, { name: 'T3 Code', url: 'https://agent.example.com/hook' })
    const sent: Record<string, any>[] = []
    setHandoffSenderForTests(async (_url, init) => {
      sent.push(JSON.parse(init.body))
      return { status: 202 }
    })
    const task = await createTask(f.proj, f.memberId, { title: 'Write the notes' })
    const before = await call(promptHandler, f.memberId, { projectId: f.proj.id, taskRef: task.key })
    expect(before.data.handoff).toMatchObject({ available: true, reason: null, agentName: 'T3 Code' })

    const result = await call(
      handoffHandler,
      f.memberId,
      { projectId: f.proj.id, taskRef: task.key },
      {
        prompt: 'Edited: only the summary',
      }
    )
    expect(result.data).toMatchObject({ handedOff: true, task: task.key, agent: 'T3 Code' })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.prompt).toBe('Edited: only the summary')
    expect(sent[0]!.task.key).toBe(task.key)

    const after = await call(promptHandler, f.memberId, { projectId: f.proj.id, taskRef: task.key })
    expect(after.data.lastHandoff).toMatchObject({ byUserId: f.memberId, agent: 'T3 Code' })
    // The cooldown applies to the REST route too.
    expect(await failure(call(handoffHandler, f.memberId, { projectId: f.proj.id, taskRef: task.key }))).toEqual({
      status: 409,
      code: 'TOO_SOON',
    })

    // Without an edit, the built prompt goes out.
    const second = await createTask(f.proj, f.memberId, { title: 'Second', description: 'Do it.' })
    await call(handoffHandler, f.memberId, { projectId: f.proj.id, taskRef: second.key })
    const built = await call(promptHandler, f.memberId, { projectId: f.proj.id, taskRef: second.key })
    expect(sent[1]!.prompt).toBe(built.data.prompt)

    const done = await createTask(f.proj, f.memberId, { title: 'Finished' })
    await updateTask(f.proj.id, done.id, f.memberId, { status: 'done' })
    const doneView = await call(promptHandler, f.memberId, { projectId: f.proj.id, taskRef: done.key })
    expect(doneView.data.handoff).toMatchObject({ available: false, reason: 'done' })
    expect(await failure(call(handoffHandler, f.memberId, { projectId: f.proj.id, taskRef: done.key }))).toEqual({
      status: 409,
      code: 'TASK_DONE',
    })

    const personal = await createPersonalTask(f.memberId, { title: 'Mine' })
    const personalView = await call(promptHandler, f.memberId, { projectId: 'personal', taskRef: personal.key })
    expect(personalView.data.prompt.split('\n')[1]).toMatch(/^Personal task\. Link:/)
    expect(personalView.data.handoff).toMatchObject({ available: false, reason: 'personal', agentName: null })
    expect(await failure(call(handoffHandler, f.memberId, { projectId: 'personal', taskRef: personal.key }))).toEqual({
      status: 400,
      code: 'PERSONAL_TASK',
    })
    expect(sent).toHaveLength(2)
  })

  it('prints checklist, needs, unlocks and area, and offers Start only when ready and in an agents area (#287)', async () => {
    await saveAgentWebhook(f.orgId, f.ownerId, { name: 'T3 Code', url: 'https://agent.example.com/hook' })
    const sent: Record<string, any>[] = []
    setHandoffSenderForTests(async (_url, init) => {
      sent.push(JSON.parse(init.body))
      return { status: 202 }
    })
    const software = await createArea(f.proj.id, f.ownerId, { name: 'Software' })
    const hardware = await createArea(f.proj.id, f.ownerId, { name: 'Hardware' })
    expect([software.agents, hardware.agents]).toEqual([true, false])

    const first = await createTask(f.proj, f.memberId, { title: 'Pick the chip', status: 'todo' })
    const task = await createTask(f.proj, f.memberId, { title: 'Port the driver', status: 'todo', areaId: software.id })
    const next = await createTask(f.proj, f.memberId, { title: 'Ship it', status: 'todo' })
    await applyTaskDependencyChanges(f.memberId, [
      { action: 'add', taskId: task.id, needsTaskId: first.id },
      { action: 'add', taskId: next.id, needsTaskId: task.id },
    ])
    await addChecklistItem(f.proj.id, task.id, f.memberId, { text: 'Compile' })
    const params = { projectId: f.proj.id, taskRef: task.key }

    const blocked = await call(promptHandler, f.memberId, params)
    expect(blocked.data.prompt).toContain('Area: Software')
    expect(blocked.data.prompt).toContain('- [ ] Compile')
    expect(blocked.data.prompt).toContain(`Finished before this: ${first.key} Pick the chip (still open)`)
    expect(blocked.data.prompt).toContain(`Waiting on this task: ${next.key} Ship it`)
    expect(blocked.data.handoff).toMatchObject({ available: false, reason: 'blocked' })
    expect(await failure(call(handoffHandler, f.memberId, params))).toMatchObject({ code: 'TASK_BLOCKED' })

    await updateTask(f.proj.id, first.id, f.memberId, { status: 'done' })
    await updateTask(f.proj.id, task.id, f.memberId, { areaId: hardware.id })
    expect((await call(promptHandler, f.memberId, params)).data.handoff).toMatchObject({ reason: 'area' })
    expect(await failure(call(handoffHandler, f.memberId, params))).toMatchObject({ code: 'AGENT_AREA' })

    await updateArea(f.proj.id, hardware.id, { agents: true })
    const ready = await call(promptHandler, f.memberId, params)
    expect(ready.data.handoff).toMatchObject({ available: true, reason: null })
    expect(ready.data.prompt).toContain(`${first.key} Pick the chip (done)`)
    await call(handoffHandler, f.memberId, params)
    expect(sent.at(-1)!.prompt).toBe(ready.data.prompt)
  })

  it('refuses an edited prompt over the limit', async () => {
    const task = await createTask(f.proj, f.memberId, { title: 'Long' })
    const result = await failure(
      call(handoffHandler, f.memberId, { projectId: f.proj.id, taskRef: task.key }, { prompt: 'x'.repeat(20_001) })
    )
    expect(result.status).toBe(400)
  })
})
