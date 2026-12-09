import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { product, project } from '../../server/database/schema/feedback'
import { taskProjectSettings } from '../../server/database/schema/tasks'
import { createPersonalTask, createTask, listTaskProjectRefs, updateTask } from '../../server/services/tasks/tasks'
import { createTaskComment } from '../../server/services/tasks/comments'
import { transferBetweenProjects, transferToProject } from '../../server/services/tasks/transfer'
import {
  ensureWorkspaceProject,
  getWorkspaceProject,
  workspaceProjectDto,
} from '../../server/services/tasks/workspace-project'
import { requireGithubConnectableProject } from '../../server/services/github/repos'
import {
  getProjectRole,
  listAccessibleProjectIds,
  listAccessibleProjects,
  listAccessibleProjectsForUser,
} from '../../server/utils/project-access'
import { setActiveProjectForSession } from '../../server/utils/project-context'
import { projectIdentityIndex } from '../../server/utils/project-summary'
import { authorizeChannel } from '../../server/utils/realtime-channels'
import { projectChannel } from '../../server/services/realtime/types'
import { taskFixture } from './task-fixtures'

// project-context uses Nuxt's auto-imported createError.
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const f = taskFixture('task_ws_project')
const suffix = randomUUID()
/** Admin of the workspace whose real project already took the key TEAM. */
const teamOrgId = `task_ws_project_team_org_${suffix}`
const teamProjectId = `task_ws_project_team_${suffix}`
/** A member of the workspace who is not in the restricted project. */
const annId = `task_ws_project_ann_${suffix}`

async function statusOf(promise: Promise<unknown> | (() => unknown)): Promise<number> {
  try {
    await (typeof promise === 'function' ? promise() : promise)
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

describe('No project, the hidden workspace project (real Postgres)', () => {
  beforeAll(async () => {
    await f.setup()
    await db.insert(user).values({ id: annId, name: 'Ann', email: `${annId}@example.com` })
    await db.insert(member).values({ id: randomUUID(), organizationId: f.orgId, userId: annId, role: 'member' })
    // `other` is restricted and Ann has no row: she cannot open it, but she can open No project.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.other.id))
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, annId))
    const { organization } = await import('../../server/database/schema/auth')
    await db.delete(organization).where(eq(organization.id, teamOrgId))
    await f.teardown()
  })

  it('does not exist until first used; concurrent first uses create exactly one, keyed TEAM', async () => {
    expect(await getWorkspaceProject(f.orgId)).toBeNull()
    const made = await Promise.all([1, 2, 3, 4].map(() => ensureWorkspaceProject(f.orgId, f.ownerId)))
    expect(new Set(made.map((p) => p.id)).size).toBe(1)
    const rows = await db
      .select()
      .from(project)
      .where(and(eq(project.organizationId, f.orgId), eq(project.kind, 'workspace')))
    expect(rows).toHaveLength(1)
    const ws = rows[0]!
    expect(ws).toMatchObject({ name: 'No project', accessMode: 'workspace', isPublic: false })
    expect(await db.select().from(product).where(eq(product.projectId, ws.id))).toHaveLength(1)
    expect(await workspaceProjectDto(ws)).toEqual({
      id: ws.id,
      name: 'No project',
      key: 'TEAM',
      organizationId: f.orgId,
    })
  })

  it('takes the next free key when a project already uses TEAM', async () => {
    const { organization } = await import('../../server/database/schema/auth')
    await db.insert(organization).values({ id: teamOrgId, name: 'Team org', slug: `team-org-${suffix}` })
    await db.insert(member).values({ id: randomUUID(), organizationId: teamOrgId, userId: f.ownerId, role: 'owner' })
    await db.insert(project).values({
      id: teamProjectId,
      organizationId: teamOrgId,
      name: 'Team',
      slug: `team-${suffix}`,
      settings: { tasksEnabled: true },
    })
    await db.insert(taskProjectSettings).values({ projectId: teamProjectId, organizationId: teamOrgId, key: 'TEAM' })
    const ws = await ensureWorkspaceProject(teamOrgId, f.ownerId)
    expect((await workspaceProjectDto(ws)).key).toBe('TEAM2')
  })

  it('someone removed from the workspace creates nothing', async () => {
    const orgId = `task_ws_project_gone_${suffix}`
    const { organization } = await import('../../server/database/schema/auth')
    await db.insert(organization).values({ id: orgId, name: 'Gone org', slug: `gone-org-${suffix}` })
    try {
      expect(await statusOf(ensureWorkspaceProject(orgId, annId))).toBe(403)
      expect(await getWorkspaceProject(orgId)).toBeNull()
    } finally {
      await db.delete(organization).where(eq(organization.id, orgId))
    }
  })

  it('every workspace member can open it (admins administer it); outsiders cannot', async () => {
    const ws = (await getWorkspaceProject(f.orgId))!
    expect(await getProjectRole(ws.id, annId)).toBe('member')
    expect(await getProjectRole(ws.id, f.memberId)).toBe('member')
    expect(await getProjectRole(ws.id, f.ownerId)).toBe('admin')
    expect(await getProjectRole(ws.id, f.outsiderId)).toBeNull()
    expect((await authorizeChannel(projectChannel(ws.id), annId)).allowed).toBe(true)
    expect((await authorizeChannel(projectChannel(ws.id), f.outsiderId)).allowed).toBe(false)
  })

  it('works like any project: create, assign anyone in the workspace, comment', async () => {
    const ws = (await getWorkspaceProject(f.orgId))!
    const created = await createTask(ws, annId, { title: 'Order office chairs', assigneeIds: [f.memberId] })
    expect(created.key).toBe('TEAM-1')
    const updated = await updateTask(ws.id, created.id, f.memberId, { assigneeIds: [f.memberId, annId] })
    expect(updated.task.assignees.map((a) => a.id).sort()).toEqual([annId, f.memberId].sort())
    const comment = await createTaskComment(ws.id, created.id, f.ownerId, { body: 'Ordered' })
    expect(comment).toBeTruthy()
    expect(await statusOf(updateTask(ws.id, created.id, annId, { assigneeIds: [f.outsiderId] }))).toBe(400)
  })

  it('moves in from personal tasks and out to a project (Stage 10) like any project', async () => {
    const ws = (await getWorkspaceProject(f.orgId))!
    const mine = await createPersonalTask(annId, { title: 'Plan the team day' })
    const moved = await transferToProject(annId, mine.id, ws)
    expect(moved.projectId).toBe(ws.id)
    expect(moved.key).toMatch(/^TEAM-\d+$/)
    const out = await transferBetweenProjects(ws.id, moved.id, f.proj, annId)
    expect(out.projectId).toBe(f.proj.id)
    const back = await transferBetweenProjects(f.proj.id, out.id, ws, annId)
    expect(back.projectId).toBe(ws.id)
  })

  it('is never listed among the workspace projects, never active, never connectable to GitHub', async () => {
    const ws = (await getWorkspaceProject(f.orgId))!
    expect((await listAccessibleProjects(f.orgId, f.ownerId)).map((p) => p.id)).not.toContain(ws.id)
    expect((await listAccessibleProjects(f.orgId, f.ownerId, { includeWorkspace: true })).map((p) => p.id)).toContain(
      ws.id
    )
    expect((await listAccessibleProjectsForUser(annId)).map((p) => p.id)).not.toContain(ws.id)
    expect((await listAccessibleProjectsForUser(annId, { includeWorkspace: true })).map((p) => p.id)).toContain(ws.id)
    expect(await listAccessibleProjectIds(f.ownerId)).not.toContain(ws.id)
    expect((await projectIdentityIndex(f.orgId)).has(ws.id)).toBe(false)
    expect(
      await statusOf(
        setActiveProjectForSession({
          target: { kind: 'session', token: 'unused' },
          userId: f.ownerId,
          projectId: ws.id,
        })
      )
    ).toBe(404)
    expect(await statusOf(() => requireGithubConnectableProject(ws))).toBe(400)
    expect(await statusOf(() => requireGithubConnectableProject({ ...f.proj, kind: 'standard' }))).toBe(200)
  })

  it('project refs (the Move dialog list) mark it and call it No project', async () => {
    const ws = (await getWorkspaceProject(f.orgId))!
    const refs = await listTaskProjectRefs([f.proj.id, ws.id])
    expect(refs.map((ref) => [ref.id, ref.isWorkspace])).toEqual([
      [f.proj.id, false],
      [ws.id, true],
    ])
    expect(refs[1]!.name).toBe('No project')
  })
})
