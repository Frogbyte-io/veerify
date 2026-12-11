import { randomInt, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { githubInstallation, githubRepoConnection, taskGithubIssue } from '../../server/database/schema/github'
import { task } from '../../server/database/schema/tasks'
import { taskFixture } from './task-fixtures'

/** Stage 07A: one task per issue and one issue per task are database constraints. */
describe('GitHub issue links (real Postgres)', () => {
  const fx = taskFixture('gh_schema')
  const base = randomInt(1e12, 2 ** 46)
  const installationRowId = randomUUID()
  const taskIds = [randomUUID(), randomUUID(), randomUUID()]

  function link(taskId: string, overrides: Partial<typeof taskGithubIssue.$inferInsert> = {}) {
    return db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId,
      installationRowId,
      repoId: base,
      repoFullName: 'acme/web',
      issueNumber: 1,
      issueId: base + 1,
      issueNodeId: `I_${base}_1`,
      ...overrides,
    })
  }

  beforeAll(async () => {
    await fx.setup()
    await db.insert(githubInstallation).values({
      id: installationRowId,
      organizationId: fx.orgId,
      installationId: base,
      accountId: base,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    await db.insert(task).values(
      taskIds.map((id, index) => ({
        id,
        projectId: fx.proj.id,
        number: index + 1,
        title: `T${index}`,
        position: index,
      }))
    )
  })

  afterAll(async () => {
    await fx.teardown()
  })

  it('allows one task per issue: by repository and number, and by node id', async () => {
    await link(taskIds[0])
    await expect(link(taskIds[1], { issueNodeId: `I_${base}_other` })).rejects.toMatchObject({
      cause: expect.objectContaining({ code: '23505' }),
    })
    await expect(link(taskIds[1], { issueNumber: 2 })).rejects.toMatchObject({
      cause: expect.objectContaining({ code: '23505' }),
    })
    // The same number in another repository is another issue.
    await link(taskIds[1], { repoId: base + 1, issueNodeId: `I_${base}_2` })
  })

  it('allows one issue per task', async () => {
    await expect(link(taskIds[0], { issueNumber: 3, issueNodeId: `I_${base}_3` })).rejects.toMatchObject({
      cause: expect.objectContaining({ code: '23505' }),
    })
  })

  it('needs the issue while linked, and a reason only while broken', async () => {
    await expect(link(taskIds[2], { issueNumber: null, issueNodeId: null })).rejects.toMatchObject({
      cause: expect.objectContaining({ code: '23514' }),
    })
    await expect(
      link(taskIds[2], { issueNumber: 4, issueNodeId: `I_${base}_4`, state: 'broken' })
    ).rejects.toMatchObject({ cause: expect.objectContaining({ code: '23514' }) })
    // Several issue creates may be pending at once (no number or node id yet).
    await link(taskIds[2], { issueNumber: null, issueNodeId: null, issueId: null, state: 'pending_create' })
  })

  it('leaves auto-import unanswered (null) on connections that did not choose', async () => {
    const id = randomUUID()
    await db.insert(githubRepoConnection).values({
      id,
      projectId: fx.proj.id,
      installationRowId,
      repoId: base,
      repoFullName: 'acme/web',
    })
    const [row] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, id))
    expect(row.autoImport).toBeNull()
  })

  it("holds a connection's default type and priority to the task values", async () => {
    const connection = (repoOffset: number, overrides: Partial<typeof githubRepoConnection.$inferInsert>) =>
      db.insert(githubRepoConnection).values({
        id: randomUUID(),
        projectId: fx.proj.id,
        installationRowId,
        repoId: base + repoOffset,
        repoFullName: `acme/web-${repoOffset}`,
        ...overrides,
      })
    const violates = { cause: expect.objectContaining({ code: '23514' }) }
    await expect(connection(10, { defaultType: 'epic' })).rejects.toMatchObject(violates)
    await expect(connection(11, { defaultPriority: 'critical' })).rejects.toMatchObject(violates)
    await connection(12, { defaultType: 'bug', defaultPriority: 'urgent' })
    await connection(13, { defaultType: null, defaultPriority: null })
  })
})
