import { randomInt, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import {
  githubInstallation,
  githubLabelMapping,
  githubRepoConnection,
  githubSyncOp,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { taskLabel } from '../../server/database/schema/tasks'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { queueLinkReads } from '../../server/services/github/outbox'
import {
  connectionLabelMap,
  listLabelMappings,
  mapAllByName,
  setLabelMapping,
} from '../../server/services/github/labels'
import { resetQuotas } from '../../server/services/github/quota'
import { updateConnection } from '../../server/services/github/repos'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { createLabel } from '../../server/services/tasks/labels'
import { createTask } from '../../server/services/tasks/tasks'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Stage 08B, Task 1: mapping GitHub labels to Tasks labels per repository connection. Reserved labels (type, priority,
 * routing) cannot be mapped; one to one per connection; create copies GitHub's name and colour; map-all; members read,
 * project admins write; GitHub down changes nothing; a mapping change clears the label from the links' snapshots and
 * queues a read of each linked issue.
 */
describe('GitHub label mapping (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_labelmap')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  let config: GithubAppConfig
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let connectionId = ''
  let otherConnectionId = ''
  let idBase = base + 5000
  const proj = () => ({ id: fx.proj.id, organizationId: fx.orgId })

  const errorCode = (error: unknown) => (error as { data?: { error?: { code?: string } } }).data?.error?.code

  beforeAll(async () => {
    stubGithubEnv()
    config = readGithubAppConfig(TEST_GITHUB_ENV)!
    await fx.setup()
    await db.insert(githubInstallation).values({
      id: rowId,
      organizationId: fx.orgId,
      installationId,
      accountId: installationId,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    connectionId = randomUUID()
    otherConnectionId = randomUUID()
    await db.insert(githubRepoConnection).values([
      {
        id: connectionId,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        isDefault: true,
        labelFilter: 'team-web',
        repoVisibility: 'public',
      },
      {
        // Another project routes the repository's `team-api` issues.
        id: otherConnectionId,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        labelFilter: 'team-api',
        repoVisibility: 'public',
      },
    ])
  })

  beforeEach(async () => {
    github = fakeGithub({ idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    for (const [name, color] of [
      ['bug', 'd73a4a'],
      ['frontend', '0e8a16'],
      ['docs', '0075ca'],
      ['type:bug', 'ededed'],
      ['Priority: High', 'ededed'],
      ['team-web', 'ededed'],
      ['team-api', 'ededed'],
    ] as const) {
      github.addLabel(repo, name, color)
    }
    resetQuotas()
    clearEtagCache()
    await db.delete(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
    await db.delete(taskLabel).where(eq(taskLabel.projectId, fx.proj.id))
  })

  afterEach(async () => {
    idBase += 100_000
    vi.unstubAllGlobals()
    await db.delete(githubSyncOp).where(eq(githubSyncOp.kind, 'issue_read'))
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fx.teardown()
  })

  const idOf = (name: string) => github.labelOf(repo, name).id

  it('lists the labels with reserved reasons; type, priority and routing labels cannot be mapped', async () => {
    const view = await listLabelMappings(config, proj(), connectionId)
    const reserved = Object.fromEntries(view.labels.map((label) => [label.name, label.reserved]))
    expect(reserved).toEqual({
      bug: null,
      docs: null,
      frontend: null,
      'Priority: High': 'priority',
      'team-api': 'routing_elsewhere',
      'team-web': 'routing',
      'type:bug': 'type',
    })
    expect(view.labels.find((label) => label.name === 'bug')).toMatchObject({ color: '#d73a4a', taskLabelId: null })
    expect(view.complete).toBe(true)
    for (const name of ['type:bug', 'Priority: High', 'team-web', 'team-api']) {
      await expect(setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf(name), 'create')).rejects.toSatisfy(
        (error) => errorCode(error) === 'LABEL_RESERVED'
      )
    }
    expect(await db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))).toEqual(
      []
    )
  })

  it('create copies GitHub’s name and colour once, and reuses a label of the same name', async () => {
    const created = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    const [label] = await db.select().from(taskLabel).where(eq(taskLabel.id, created.taskLabelId!))
    expect(label).toMatchObject({ name: 'bug', color: '#d73a4a' })
    const existing = await createLabel(fx.proj.id, fx.ownerId, { name: 'Frontend', color: '#3b82f6' })
    const reused = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('frontend'), 'create')
    expect(reused.taskLabelId).toBe(existing.id)
    const view = await listLabelMappings(config, proj(), connectionId)
    expect(view.labels.find((item) => item.name === 'frontend')?.taskLabelId).toBe(existing.id)
    const [mapping] = await db
      .select()
      .from(githubLabelMapping)
      .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.githubLabelId, idOf('bug'))))
    expect(mapping).toMatchObject({
      repoId,
      githubLabelName: 'bug',
      githubLabelNodeId: github.labelOf(repo, 'bug').node_id,
    })
  })

  it('is one to one per connection, refuses a label of another project, and unmaps', async () => {
    const label = await createLabel(fx.proj.id, fx.ownerId, { name: 'Web' })
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), { labelId: label.id })
    await expect(
      setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), { labelId: label.id })
    ).rejects.toSatisfy((error) => errorCode(error) === 'LABEL_MAPPED')
    const foreign = await createLabel(fx.other.id, fx.ownerId, { name: 'Elsewhere' })
    await expect(
      setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), { labelId: foreign.id })
    ).rejects.toSatisfy((error) => errorCode(error) === 'UNKNOWN_LABEL')
    // Moving `bug` to another label frees the first one.
    const other = await createLabel(fx.proj.id, fx.ownerId, { name: 'Other' })
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), { labelId: other.id })
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), { labelId: label.id })
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), 'none')
    const rows = await db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
    expect(rows.map((row) => [row.githubLabelId, row.taskLabelId])).toEqual([[idOf('bug'), other.id]])
  })

  it('map all by name maps, creates and reports what it skipped', async () => {
    const docs = await createLabel(fx.proj.id, fx.ownerId, { name: 'Docs' })
    const taken = await createLabel(fx.proj.id, fx.ownerId, { name: 'frontend' })
    // `frontend`'s namesake is mapped to `bug` already.
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), { labelId: taken.id })
    const result = await mapAllByName(config, proj(), fx.ownerId, connectionId)
    expect(result).toEqual({
      mapped: 1,
      created: 0,
      complete: true,
      skipped: [{ name: 'frontend', reason: 'label_mapped_elsewhere' }],
    })
    const view = await listLabelMappings(config, proj(), connectionId)
    expect(view.labels.find((item) => item.name === 'docs')?.taskLabelId).toBe(docs.id)
    // Reserved labels stay unmapped.
    expect(view.labels.filter((item) => item.reserved).every((item) => item.taskLabelId === null)).toBe(true)

    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'none')
    const again = await mapAllByName(config, proj(), fx.ownerId, connectionId)
    // `frontend` is free again, and `bug` gets a new label.
    expect(again).toEqual({ mapped: 2, created: 1, complete: true, skipped: [] })
    const [bug] = await db
      .select()
      .from(taskLabel)
      .where(and(eq(taskLabel.projectId, fx.proj.id), eq(taskLabel.name, 'bug')))
    expect(bug).toMatchObject({ color: '#d73a4a' })
  })

  it('members read the mapping; only project admins write it', async () => {
    await expect(listLabelMappings(config, proj(), connectionId)).resolves.toMatchObject({ connectionId })
    await expect(
      setLabelMapping(config, proj(), fx.memberId, connectionId, idOf('bug'), 'create')
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(mapAllByName(config, proj(), fx.memberId, connectionId)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('a repository GitHub now reports private shows no labels without the sharing confirmation', async () => {
    repo.visibility = 'private'
    await expect(listLabelMappings(config, proj(), connectionId)).rejects.toMatchObject({ statusCode: 409 })
    await expect(
      setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(github.apiCalls().some((call) => call.path.endsWith('/labels'))).toBe(false)
  })

  it('a GitHub that cannot say whether a missing label is gone keeps its mapping', async () => {
    const bug = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    github.options.labelsHiddenFromListing.add('bug')
    clearEtagCache()
    github.failNext((call) => call.path === '/graphql', 200)
    await expect(listLabelMappings(config, proj(), connectionId)).rejects.toMatchObject({ statusCode: 502 })
    const rows = await db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
    expect(rows.map((row) => row.taskLabelId)).toEqual([bug.taskLabelId])
  })

  it('a label renamed on GitHub into a reserved one while it was being mapped is unmapped again', async () => {
    github.afterApplied(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/labels`,
      () => {
        github.renameLabel(repo, 'docs', 'type:docs-bug')
      }
    )
    const docsId = idOf('docs')
    await expect(setLabelMapping(config, proj(), fx.ownerId, connectionId, docsId, 'create')).rejects.toSatisfy(
      (error) => errorCode(error) === 'LABEL_RESERVED'
    )
    const rows = await db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
    expect(rows).toEqual([])
  })

  it('a mapping GitHub cannot confirm right after the write stays inert until it can', async () => {
    github.afterApplied(
      (call) => call.method === 'GET' && call.path === `/repositories/${repoId}/labels`,
      () => {
        // The check right after the write cannot reach GitHub.
        github.failNext((call) => call.path === '/graphql', 502)
      }
    )
    await expect(
      setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), 'create')
    ).rejects.toMatchObject({ statusCode: 502 })
    const [pending] = await db
      .select()
      .from(githubLabelMapping)
      .where(eq(githubLabelMapping.connectionId, connectionId))
    expect(pending).toMatchObject({ githubLabelId: idOf('docs'), verifiedAt: null })
    expect((await connectionLabelMap(db, connectionId)).rows).toEqual([])
    // The worker is asked to check again (the connection's repository read).
    const reads = await db
      .select()
      .from(githubSyncOp)
      .where(and(eq(githubSyncOp.kind, 'repo_read'), eq(githubSyncOp.connectionId, connectionId)))
    expect(reads).toHaveLength(1)
    await db.delete(githubSyncOp).where(eq(githubSyncOp.connectionId, connectionId))
    // Listing again (GitHub answers now) confirms it.
    clearEtagCache()
    const view = await listLabelMappings(config, proj(), connectionId)
    expect(view.labels.find((label) => label.name === 'docs')).toMatchObject({ pending: false })
    expect((await connectionLabelMap(db, connectionId)).rows).toHaveLength(1)
  })

  it('saving a mapping unchanged is not checked again, so a GitHub hiccup cannot remove it', async () => {
    const docs = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), 'create')
    github.failNext((call) => call.path === '/graphql', 502)
    await expect(
      setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), { labelId: docs.taskLabelId! })
    ).resolves.toEqual({ taskLabelId: docs.taskLabelId })
    expect((await connectionLabelMap(db, connectionId)).rows).toHaveLength(1)
  })

  it('confirming a private repository’s sharing has its label mappings checked', async () => {
    await db
      .update(githubRepoConnection)
      .set({ repoVisibility: 'private', contentSharedAt: null })
      .where(eq(githubRepoConnection.id, connectionId))
    const waiting = await createLabel(fx.proj.id, fx.ownerId, { name: 'Waiting on sharing' })
    await db.insert(githubLabelMapping).values({
      id: randomUUID(),
      connectionId,
      repoId,
      githubLabelId: idOf('docs'),
      githubLabelNodeId: github.labelOf(repo, 'docs').node_id,
      githubLabelName: 'docs',
      taskLabelId: waiting.id,
      verifiedAt: null,
    })
    try {
      await updateConnection(proj(), fx.ownerId, connectionId, { confirmPrivate: true })
      const reads = await db
        .select()
        .from(githubSyncOp)
        .where(and(eq(githubSyncOp.kind, 'repo_read'), eq(githubSyncOp.connectionId, connectionId)))
      expect(reads).toHaveLength(1)
      // The read runs and confirms the pending mapping (GitHub answers for its label).
      await runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 5_000 })
      const [confirmed] = await db
        .select()
        .from(githubLabelMapping)
        .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.taskLabelId, waiting.id)))
      expect(confirmed?.verifiedAt).not.toBeNull()
    } finally {
      await db
        .update(githubRepoConnection)
        .set({ repoVisibility: 'public', contentSharedAt: null })
        .where(eq(githubRepoConnection.id, connectionId))
      await db.delete(githubSyncOp).where(eq(githubSyncOp.connectionId, connectionId))
    }
  })

  it('a repository the app reaches again has its pending label mappings checked', async () => {
    const created = await createLabel(fx.proj.id, fx.ownerId, { name: 'Waiting' })
    await db.insert(githubLabelMapping).values({
      id: randomUUID(),
      connectionId,
      repoId,
      githubLabelId: idOf('docs'),
      githubLabelNodeId: github.labelOf(repo, 'docs').node_id,
      githubLabelName: 'docs',
      taskLabelId: created.id,
      verifiedAt: null,
    })
    await db.transaction((tx) => queueLinkReads(tx, rowId, [repoId]))
    const reads = await db
      .select()
      .from(githubSyncOp)
      .where(and(eq(githubSyncOp.kind, 'repo_read'), eq(githubSyncOp.connectionId, connectionId)))
    expect(reads).toHaveLength(1)
    await db.delete(githubSyncOp).where(eq(githubSyncOp.connectionId, connectionId))
  })

  it('GitHub down: 502 and nothing changes', async () => {
    github.failNext((call) => call.path.endsWith('/labels'), 502)
    await expect(
      setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    ).rejects.toMatchObject({ statusCode: 502 })
    expect(await db.select().from(taskLabel).where(eq(taskLabel.projectId, fx.proj.id))).toEqual([])
    expect(await db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))).toEqual(
      []
    )
  })

  it('a routing label cannot be set to a mapped label name', async () => {
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), 'create')
    await expect(updateConnection(proj(), fx.ownerId, connectionId, { labelFilter: 'Docs' })).rejects.toSatisfy(
      (error) => errorCode(error) === 'LABEL_MAPPED'
    )
    // Another project's connection of the same repository too.
    await expect(
      updateConnection({ id: fx.other.id, organizationId: fx.orgId }, fx.ownerId, otherConnectionId, {
        labelFilter: 'docs',
      })
    ).rejects.toSatisfy((error) => errorCode(error) === 'LABEL_MAPPED')
    // Also when that project reaches the repository through another installation of the workspace.
    const secondRow = randomUUID()
    await db.insert(githubInstallation).values({
      id: secondRow,
      organizationId: fx.orgId,
      installationId: installationId + 1,
      accountId: installationId + 1,
      accountLogin: 'acme-two',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
    await db
      .update(githubRepoConnection)
      .set({ installationRowId: secondRow })
      .where(eq(githubRepoConnection.id, otherConnectionId))
    try {
      await expect(
        updateConnection({ id: fx.other.id, organizationId: fx.orgId }, fx.ownerId, otherConnectionId, {
          labelFilter: 'docs',
        })
      ).rejects.toSatisfy((error) => errorCode(error) === 'LABEL_MAPPED')
    } finally {
      await db
        .update(githubRepoConnection)
        .set({ installationRowId: rowId })
        .where(eq(githubRepoConnection.id, otherConnectionId))
      await db.delete(githubInstallation).where(eq(githubInstallation.id, secondRow))
    }
  })

  it('a mapping change clears the label from the links’ snapshots and queues a read of each linked issue', async () => {
    const created = await createTask(fx.proj, fx.ownerId, { title: 'Linked' })
    const issue = github.addIssue(repo, { title: 'Linked' })
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: created.id,
      installationRowId: rowId,
      repoId,
      repoFullName: repo.full_name,
      issueNumber: issue.number,
      issueId: issue.id,
      issueNodeId: issue.node_id,
      state: 'linked',
      snapLabels: [idOf('bug'), idOf('docs')].sort((a, b) => a - b),
    })
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, created.id))
    expect(link!.snapLabels).toEqual([idOf('docs')])
    const ops = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, created.id))
    expect(ops.map((op) => op.kind)).toContain('issue_read')
  })

  it('a live label missing from the listing keeps its mapping (only GitHub’s own “gone” drops it)', async () => {
    const bug = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    github.options.labelsHiddenFromListing.add('bug')
    clearEtagCache()
    await listLabelMappings(config, proj(), connectionId)
    const [row] = await db
      .select()
      .from(githubLabelMapping)
      .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.githubLabelId, idOf('bug'))))
    expect(row?.taskLabelId).toBe(bug.taskLabelId)
  })

  it('a stale mapping of a label deleted on GitHub does not hold its Tasks label', async () => {
    const bug = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    // Deleted on GitHub (the delivery missed), then made again: a new id.
    github.deleteLabel(repo, 'bug')
    github.addLabel(repo, 'bug', 'd73a4a')
    clearEtagCache()
    const result = await mapAllByName(config, proj(), fx.ownerId, connectionId)
    expect(result.skipped).toEqual([])
    const view = await listLabelMappings(config, proj(), connectionId)
    expect(view.labels.find((item) => item.name === 'bug')?.taskLabelId).toBe(bug.taskLabelId)
  })

  it('listing stores renamed names and drops mappings of labels GitHub deleted', async () => {
    const bug = await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('bug'), 'create')
    await setLabelMapping(config, proj(), fx.ownerId, connectionId, idOf('docs'), 'create')
    const docsId = idOf('docs')
    github.renameLabel(repo, 'bug', 'defect')
    github.deleteLabel(repo, 'docs')
    clearEtagCache()
    const view = await listLabelMappings(config, proj(), connectionId)
    expect(view.labels.find((item) => item.name === 'defect')?.taskLabelId).toBe(bug.taskLabelId)
    const rows = await db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
    expect(rows.map((row) => row.githubLabelName)).toEqual(['defect'])
    expect(rows.some((row) => row.githubLabelId === docsId)).toBe(false)
    // The Veerify labels stay.
    const names = (await db.select().from(taskLabel).where(eq(taskLabel.projectId, fx.proj.id))).map((row) => row.name)
    expect(names.sort()).toEqual(['bug', 'docs'])
  })
})
