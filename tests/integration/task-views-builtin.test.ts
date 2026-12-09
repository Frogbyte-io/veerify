import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { project } from '../../server/database/schema/feedback'
import { taskLabel } from '../../server/database/schema/tasks'
import { listBuiltinViews, resetBuiltinView, saveBuiltinView } from '../../server/services/tasks/builtin-views'
import { builtinViewConfig } from '../../lib/task-view-config'
import { taskFixture } from './task-fixtures'

const f = taskFixture('task_builtin_views')
const suffix = randomUUID()
const restrictedId = `task_builtin_restricted_${suffix}`
const labelId = `task_builtin_label_${suffix}`
const foreignLabelId = `task_builtin_label_foreign_${suffix}`
const foreignProjectId = `task_builtin_foreign_${suffix}`

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

const byKey = async (userId: string, orgId = f.orgId) =>
  Object.fromEntries((await listBuiltinViews(userId, orgId)).map((view) => [view.key, view]))

describe('built-in task views (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(project).values([
      {
        id: restrictedId,
        organizationId: f.orgId,
        name: 'Secret',
        slug: `task-builtin-r-${suffix}`,
        settings: { tasksEnabled: true },
        accessMode: 'restricted',
      },
      {
        id: foreignProjectId,
        organizationId: f.otherOrgId,
        name: 'Elsewhere',
        slug: `task-builtin-f-${suffix}`,
        settings: { tasksEnabled: true },
      },
    ])
    await db.insert(taskLabel).values([
      { id: labelId, projectId: f.proj.id, name: 'bug', color: '#ef4444' },
      { id: foreignLabelId, projectId: foreignProjectId, name: 'bug', color: '#ef4444' },
    ])
  })
  afterAll(async () => {
    await f.teardown()
  })

  it('starts from the built-in defaults; only owners and admins may change the workspace default', async () => {
    const views = await byKey(f.memberId)
    expect(views.my!.config).toEqual(builtinViewConfig('my'))
    expect(views.all!.config).toEqual(builtinViewConfig('all'))
    expect(views.my!.name).toBe('My tasks')
    expect(views.my!.customized).toBe(false)
    expect(views.my!.canEditDefault).toBe(false)
    expect((await byKey(f.ownerId)).my!.canEditDefault).toBe(true)
  })

  it('a member adjusts My tasks for themselves only, and resets it', async () => {
    const saved = await saveBuiltinView(
      f.memberId,
      f.orgId,
      'my',
      { layout: 'board', filters: { assignee: 'mine' } },
      'me'
    )
    expect(saved.customized).toBe(true)
    expect(saved.config.layout).toBe('board')
    expect((await byKey(f.ownerId)).my!.config.layout).toBe('list')

    // Saving again replaces the row (one per person and view).
    await saveBuiltinView(f.memberId, f.orgId, 'my', { layout: 'people' }, 'me')
    expect((await byKey(f.memberId)).my!.config.layout).toBe('people')

    const reset = await resetBuiltinView(f.memberId, f.orgId, 'my', 'me')
    expect(reset.customized).toBe(false)
    expect(reset.config).toEqual(builtinViewConfig('my'))
  })

  it('the workspace default reaches everyone who has not adjusted the view; members get 403', async () => {
    expect(await statusOf(saveBuiltinView(f.memberId, f.orgId, 'all', { layout: 'board' }, 'workspace'))).toBe(403)
    expect(await statusOf(resetBuiltinView(f.memberId, f.orgId, 'all', 'workspace'))).toBe(403)

    await saveBuiltinView(f.memberId, f.orgId, 'all', { layout: 'timeline' }, 'me')
    const saved = await saveBuiltinView(f.ownerId, f.orgId, 'all', { layout: 'board', grouping: 'status' }, 'workspace')
    expect(saved.workspaceCustomized).toBe(true)

    const member = (await byKey(f.memberId)).all!
    expect(member.config.layout).toBe('timeline')
    expect(member.workspaceConfig.layout).toBe('board')
    await resetBuiltinView(f.memberId, f.orgId, 'all', 'me')
    expect((await byKey(f.memberId)).all!.config.layout).toBe('board')

    await resetBuiltinView(f.ownerId, f.orgId, 'all', 'workspace')
    expect((await byKey(f.memberId)).all!.config).toEqual(builtinViewConfig('all'))
  })

  it('refuses a project the caller cannot open, of another workspace, or as a workspace default', async () => {
    const filtered = (projectId: string) => ({ filters: { project: projectId } })
    expect(await statusOf(saveBuiltinView(f.memberId, f.orgId, 'all', filtered(restrictedId), 'me'))).toBe(400)
    expect(await statusOf(saveBuiltinView(f.ownerId, f.orgId, 'all', filtered(foreignProjectId), 'me'))).toBe(400)
    expect(await statusOf(saveBuiltinView(f.ownerId, f.orgId, 'all', filtered(f.proj.id), 'workspace'))).toBe(400)
    const own = await saveBuiltinView(f.memberId, f.orgId, 'all', filtered(f.proj.id), 'me')
    expect(own.config.filters.project).toBe(f.proj.id)
    const personal = await saveBuiltinView(f.ownerId, f.orgId, 'all', filtered('personal'), 'workspace')
    expect(personal.workspaceConfig.filters.project).toBe('personal')
    await resetBuiltinView(f.ownerId, f.orgId, 'all', 'workspace')
    await resetBuiltinView(f.memberId, f.orgId, 'all', 'me')
  })

  it('refuses a project with Tasks off, which the list would leave out', async () => {
    const [before] = await db.select().from(project).where(eq(project.id, f.other.id))
    await db
      .update(project)
      .set({ settings: { ...(before!.settings as object), tasksEnabled: false } })
      .where(eq(project.id, f.other.id))
    try {
      const filtered = { filters: { project: f.other.id } }
      expect(await statusOf(saveBuiltinView(f.ownerId, f.orgId, 'all', filtered, 'me'))).toBe(400)
    } finally {
      await db.update(project).set({ settings: before!.settings }).where(eq(project.id, f.other.id))
    }
  })

  it("keeps only the workspace's labels and canonicalises the config", async () => {
    const saved = await saveBuiltinView(
      f.memberId,
      f.orgId,
      'my',
      { layout: 'gallery', filters: { labels: `${foreignLabelId},${labelId},unknown`, status: 'closed' } },
      'me'
    )
    expect(saved.config.filters.labels).toBe(labelId)
    expect(saved.config.layout).toBe('list')
    expect(saved.config.filters.status).toBe('open')
    await resetBuiltinView(f.memberId, f.orgId, 'my', 'me')
  })

  it('someone outside the workspace can change nothing', async () => {
    expect(await statusOf(saveBuiltinView(f.outsiderId, f.orgId, 'my', {}, 'me'))).toBe(403)
  })
})
