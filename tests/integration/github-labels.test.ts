import { randomInt, randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, user } from '../../server/database/schema/auth'
import {
  githubInstallation,
  githubLabelMapping,
  githubRepoConnection,
  githubSyncOp,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { taskActivity, taskLabel, taskLabelAssignment } from '../../server/database/schema/tasks'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { listLabelMappings, mapAllByName, setLabelMapping } from '../../server/services/github/labels'
import { resetQuotas } from '../../server/services/github/quota'
import { updateConnection } from '../../server/services/github/repos'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { createLabel } from '../../server/services/tasks/labels'
import { createTask, updateTask } from '../../server/services/tasks/tasks'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Stage 08B: GitHub label ↔ Tasks label mapping per repository connection, and mapped labels syncing both ways on
 * linked issues. GitHub is the in-memory fake (`tests/helpers/github-fake.ts`).
 */
describe('GitHub label mapping (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_labels')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' }, member: { id: base + 101, login: 'member-gh' } }
  let config: GithubAppConfig
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  const conn = { proj: randomUUID(), other: randomUUID() }
  const deliveries: string[] = []
  const proj = () => ({ id: fx.proj.id, organizationId: fx.orgId })
  let nextNumber = 1
  let idBase = base + 5000

  const mappings = () => db.select().from(githubLabelMapping).where(eq(githubLabelMapping.connectionId, conn.proj))
  const labelsOf = (projectId: string) => db.select().from(taskLabel).where(eq(taskLabel.projectId, projectId))

  async function clearMappings() {
    await db.delete(githubLabelMapping).where(inArray(githubLabelMapping.connectionId, [conn.proj, conn.other]))
  }

  /** A task of the project linked to a new issue, snapshot agreed. */
  async function linkedTask(input: { labels?: string[]; snapLabels?: number[] } = {}) {
    const title = `Task ${randomUUID().slice(0, 8)}`
    const issue = github.addIssue(repo, {
      title,
      body: '',
      labels: ['type:task', ...(input.labels ?? [])].map((name) => ({ name })),
    })
    for (const name of input.labels ?? []) github.labelRef(repo, name)
    const created = await createTask(fx.proj, fx.ownerId, { title })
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
      snapTitle: title,
      snapBody: '',
      snapOpen: true,
      snapTypeLabel: 'task',
      snapPriorityLabel: 'none',
      snapLabels: input.snapLabels ?? [],
      remoteUpdatedAt: new Date(issue.updated_at),
    })
    return { taskId: created.id, issue }
  }

  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })

  function deliver(event: string, payload: Record<string, unknown>) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event,
      payload: {
        installation: { id: installationId },
        repository: { id: repoId, full_name: repo.full_name, visibility: 'public' },
        sender: gh.owner,
        ...payload,
      },
    })
  }

  /** The fake issue as GitHub delivers it: labels with ids. */
  const asDelivered = (issue: ReturnType<typeof github.addIssue>) => ({
    ...issue,
    labels: issue.labels.map((label) => ({ ...github.labelRef(repo, label.name) })),
  })

  const taskLabelNames = async (taskId: string) =>
    (
      await db
        .select({ name: taskLabel.name })
        .from(taskLabelAssignment)
        .innerJoin(taskLabel, eq(taskLabel.id, taskLabelAssignment.labelId))
        .where(eq(taskLabelAssignment.taskId, taskId))
    )
      .map((row) => row.name)
      .sort()

  const issueLabelNames = (number: number) =>
    repo.issues
      .get(number)!
      .labels.map((label) => label.name)
      .sort()

  async function mapLabel(name: string) {
    const mapping = await setLabelMapping(
      config,
      proj(),
      fx.ownerId,
      conn.proj,
      github.labelRef(repo, name).id,
      'create'
    )
    // The reads the mapping queued are not part of these tests' story.
    await db.delete(githubSyncOp).where(eq(githubSyncOp.kind, 'issue_read'))
    return mapping!
  }

  beforeAll(async () => {
    stubGithubEnv()
    config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig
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
    await db.insert(githubRepoConnection).values([
      {
        id: conn.proj,
        projectId: fx.proj.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        isDefault: true,
        repoVisibility: 'public',
      },
      {
        id: conn.other,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        isDefault: false,
        labelFilter: 'api',
        repoVisibility: 'public',
      },
    ])
    const now = new Date()
    await db.insert(account).values(
      [
        [fx.ownerId, gh.owner.id],
        [fx.memberId, gh.member.id],
      ].map(([userId, githubId]) => ({
        id: randomUUID(),
        accountId: String(githubId),
        providerId: 'github',
        userId: String(userId),
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.update(user).set({ githubLogin: gh.owner.login }).where(eq(user.id, fx.ownerId))
    await db.update(user).set({ githubLogin: gh.member.login }).where(eq(user.id, fx.memberId))
  })

  beforeEach(() => {
    github = fakeGithub({ users: [gh.owner, gh.member], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    for (const name of ['bug', 'frontend', 'Docs', 'type:bug', 'Priority: High', 'API']) github.labelRef(repo, name)
    resetQuotas()
    clearEtagCache()
    clearLabelCache()
  })

  afterEach(async () => {
    nextNumber = repo.nextNumber + 1
    idBase += 100_000
    vi.unstubAllGlobals()
    await clearMappings()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    if (deliveries.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    }
    await fx.teardown()
  })

  describe('mapping', () => {
    it('lists GitHub labels with reserved reasons: type, priority and another project’s routing label', async () => {
      const { labels } = await listLabelMappings(config, proj(), conn.proj)
      const reasons = Object.fromEntries(labels.map((label) => [label.name, label.reserved]))
      expect(reasons).toMatchObject({
        bug: null,
        frontend: null,
        'type:bug': 'type',
        'Priority: High': 'priority',
        API: 'routing_other',
      })
      const bug = labels.find((label) => label.name === 'bug')!
      await expect(
        setLabelMapping(
          config,
          proj(),
          fx.ownerId,
          conn.proj,
          labels.find((l) => l.name === 'type:bug')!.githubLabelId,
          'create'
        )
      ).rejects.toMatchObject({ statusCode: 400, data: { error: { code: 'LABEL_RESERVED' } } })
      await expect(
        setLabelMapping(
          config,
          proj(),
          fx.ownerId,
          conn.proj,
          labels.find((l) => l.name === 'API')!.githubLabelId,
          'create'
        )
      ).rejects.toMatchObject({ statusCode: 400, data: { error: { code: 'LABEL_RESERVED' } } })
      expect(bug.mapping).toBeNull()
    })

    it('create copies GitHub’s name and colour, and reuses a project label of the same name', async () => {
      const bugId = github.labelRef(repo, 'bug').id
      repo.labels.add('bug')
      const mapping = await setLabelMapping(config, proj(), fx.ownerId, conn.proj, bugId, 'create')
      const [created] = (await labelsOf(fx.proj.id)).filter((label) => label.id === mapping!.labelId)
      expect(created).toMatchObject({ name: 'bug', color: '#ededed' })
      // `Docs` exists in the project (any case): it is reused, not created again.
      const existing = await createLabel(fx.proj.id, fx.ownerId, { name: 'docs', color: '#123456' })
      const docs = await setLabelMapping(
        config,
        proj(),
        fx.ownerId,
        conn.proj,
        github.labelRef(repo, 'Docs').id,
        'create'
      )
      expect(docs!.labelId).toBe(existing.id)
    })

    it('is one to one per connection, refuses a label of another project, and unmaps', async () => {
      const label = await createLabel(fx.proj.id, fx.ownerId, { name: `one-${randomUUID().slice(0, 6)}` })
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'frontend').id, {
        labelId: label.id,
      })
      await expect(
        setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'bug').id, { labelId: label.id })
      ).rejects.toMatchObject({ statusCode: 409, data: { error: { code: 'LABEL_MAPPED' } } })
      const foreign = await createLabel(fx.other.id, fx.ownerId, { name: `foreign-${randomUUID().slice(0, 6)}` })
      await expect(
        setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'bug').id, { labelId: foreign.id })
      ).rejects.toMatchObject({ statusCode: 400, data: { error: { code: 'UNKNOWN_LABEL' } } })
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'frontend').id, 'none')
      expect(await mappings()).toEqual([])
    })

    it('only project admins map; GitHub down is 502 and nothing changes', async () => {
      await expect(
        setLabelMapping(config, proj(), fx.memberId, conn.proj, github.labelRef(repo, 'bug').id, 'create')
      ).rejects.toMatchObject({ statusCode: 403 })
      github.failNext((call) => call.path.endsWith('/labels'), 502)
      await expect(
        setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'bug').id, 'create')
      ).rejects.toMatchObject({ statusCode: 502 })
      expect(await mappings()).toEqual([])
    })

    it('map all by name maps the rest, creating missing labels, and skips a label mapped elsewhere here', async () => {
      const taken = await createLabel(fx.proj.id, fx.ownerId, { name: `Frontend-${randomUUID().slice(0, 4)}` })
      // The project label named like GitHub's `frontend` is already mapped to `bug` here.
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'bug').id, {
        labelId: taken.id,
      })
      await db.update(taskLabel).set({ name: 'frontend' }).where(eq(taskLabel.id, taken.id))
      const result = await mapAllByName(config, proj(), fx.ownerId, conn.proj)
      // Docs mapped (existing or created); frontend skipped (its label is mapped to bug); reserved ones untouched.
      expect(result).toMatchObject({ skipped: 1 })
      const names = (await listLabelMappings(config, proj(), conn.proj)).labels
        .filter((label) => label.mapping)
        .map((label) => label.name)
        .sort()
      expect(names).toEqual(['Docs', 'bug'])
    })

    it('a routing label cannot take the name of a mapped label', async () => {
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'frontend').id, 'create')
      await expect(updateConnection(proj(), fx.ownerId, conn.proj, { labelFilter: 'Frontend' })).rejects.toMatchObject({
        statusCode: 409,
        data: { error: { code: 'LABEL_MAPPED' } },
      })
    })

    it('mapping clears the label from linked issues’ base and reads them again; GitHub renames refresh the name', async () => {
      const bugId = github.labelRef(repo, 'bug').id
      const { taskId } = await linkedTask({ labels: ['bug'], snapLabels: [bugId] })
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, bugId, 'create')
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([])
      const ops = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      expect(ops.map((op) => op.kind)).toEqual(['issue_read'])
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))

      github.renameLabel(repo, 'bug', 'defect')
      await listLabelMappings(config, proj(), conn.proj)
      expect((await mappings())[0]).toMatchObject({ githubLabelId: bugId, githubLabelName: 'defect' })
      // Deleted on GitHub (no webhook): the next listing drops the mapping; the Tasks label stays.
      const labelId = (await mappings())[0]!.taskLabelId
      github.deleteLabel(repo, 'defect')
      await listLabelMappings(config, proj(), conn.proj)
      expect(await mappings()).toEqual([])
      expect((await labelsOf(fx.proj.id)).some((label) => label.id === labelId)).toBe(true)
    })
  })

  describe('sync', () => {
    it('a mapped label added or removed on GitHub follows on the task; unmapped labels on either side stay put', async () => {
      const bug = await mapLabel('bug')
      const own = await createLabel(fx.proj.id, fx.ownerId, { name: `own-${randomUUID().slice(0, 6)}` })
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { labelIds: [own.id] })
      await db.delete(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      const fake = repo.issues.get(issue.number)!
      fake.labels.push({ name: 'bug' }, { name: 'frontend' })
      fake.updated_at = github.tick()
      await deliver('issues', { action: 'labeled', issue: asDelivered(fake), label: github.labelRef(repo, 'bug') })
      expect(await taskLabelNames(taskId)).toEqual([bug.labelName, own.name].sort())
      const activity = await db.select().from(taskActivity).where(eq(taskActivity.taskId, taskId))
      expect(activity.some((row) => row.kind === 'labels_changed' && (row.data as any).added?.includes('bug'))).toBe(
        true
      )
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([github.labelRef(repo, 'bug').id])

      fake.labels = fake.labels.filter((label) => label.name !== 'bug')
      fake.updated_at = github.tick()
      await deliver('issues', { action: 'unlabeled', issue: asDelivered(fake), label: github.labelRef(repo, 'bug') })
      expect(await taskLabelNames(taskId)).toEqual([own.name])
      // Nothing about labels went to GitHub: the unmapped task label never leaves Veerify.
      await runWorker()
      expect(issueLabelNames(issue.number)).toEqual(['frontend', 'type:task'])
    })

    it('a mapped label added or removed on the task goes to GitHub by node id; unmapped ones queue nothing', async () => {
      const bug = await mapLabel('bug')
      const own = await createLabel(fx.proj.id, fx.ownerId, { name: `own-${randomUUID().slice(0, 6)}` })
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [own.id] })
      expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).toEqual([])

      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [bug.labelId] })
      await runWorker()
      expect(issueLabelNames(issue.number)).toEqual(['bug', 'type:task'])
      const graphql = github.writes().filter((call) => call.path === '/graphql')
      expect(graphql).toHaveLength(1)
      expect(graphql[0]!.body.variables.labelIds).toEqual([github.labelRef(repo, 'bug').node_id])
      expect(github.writes().some((call) => call.path.endsWith(`/issues/${issue.number}/labels`))).toBe(false)
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([github.labelRef(repo, 'bug').id])

      // The echo changes nothing and records nothing.
      const before = (await db.select().from(taskActivity).where(eq(taskActivity.taskId, taskId))).length
      const fake = repo.issues.get(issue.number)!
      await deliver('issues', { action: 'labeled', issue: asDelivered(fake), label: github.labelRef(repo, 'bug') })
      expect((await db.select().from(taskActivity).where(eq(taskActivity.taskId, taskId))).length).toBe(before)

      await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [bug.labelId] })
      await runWorker()
      expect(issueLabelNames(issue.number)).toEqual(['type:task'])
      expect(await taskLabelNames(taskId)).toEqual([own.name])
    })

    it('mapping a label ends in the union on linked issues: nothing is removed on either side', async () => {
      const bugTaskLabel = await createLabel(fx.proj.id, fx.ownerId, { name: `bugs-${randomUUID().slice(0, 6)}` })
      const { taskId, issue } = await linkedTask({ labels: ['frontend'] })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { labelIds: [bugTaskLabel.id] })
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'bug').id, {
        labelId: bugTaskLabel.id,
      })
      await setLabelMapping(config, proj(), fx.ownerId, conn.proj, github.labelRef(repo, 'frontend').id, 'create')
      await runWorker()
      await runWorker()
      expect(issueLabelNames(issue.number)).toEqual(['bug', 'frontend', 'type:task'])
      expect(await taskLabelNames(taskId)).toEqual([bugTaskLabel.name, 'frontend'].sort())
    })

    it('label.edited renames only the stored GitHub name; label.deleted drops the mapping and keeps the Tasks label', async () => {
      const bug = await mapLabel('bug')
      const renamed = github.renameLabel(repo, 'bug', 'defect')
      await deliver('label', { action: 'edited', label: renamed, changes: { name: { from: 'bug' } } })
      expect((await mappings())[0]).toMatchObject({ githubLabelName: 'defect', taskLabelId: bug.labelId })
      expect((await labelsOf(fx.proj.id)).find((label) => label.id === bug.labelId)?.name).toBe('bug')
      await deliver('label', { action: 'deleted', label: renamed })
      expect(await mappings()).toEqual([])
      expect((await labelsOf(fx.proj.id)).some((label) => label.id === bug.labelId)).toBe(true)
    })

    it('a label GitHub no longer has (missed delete) drops its mapping instead of failing the push', async () => {
      const bug = await mapLabel('bug')
      const { taskId, issue } = await linkedTask()
      github.deleteLabel(repo, 'bug')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [bug.labelId] })
      await runWorker()
      expect(await mappings()).toEqual([])
      expect(await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).toEqual([])
      expect(issueLabelNames(issue.number)).toEqual(['type:task'])
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.syncError).toBeNull()
    })

    it('an imported issue gets its mapped labels', async () => {
      const bug = await mapLabel('bug')
      await db.update(githubRepoConnection).set({ autoImport: true }).where(eq(githubRepoConnection.id, conn.proj))
      try {
        const fake = github.addIssue(repo, {
          title: 'Imported with labels',
          labels: [{ name: 'bug' }, { name: 'frontend' }],
          assignees: [{ ...gh.owner, avatar_url: null }],
        })
        await deliver('issues', { action: 'opened', issue: asDelivered(fake) })
        const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, fake.node_id))
        expect(await taskLabelNames(link!.taskId)).toEqual([bug.labelName])
        expect(link!.snapLabels).toEqual([github.labelRef(repo, 'bug').id])
      } finally {
        await db.update(githubRepoConnection).set({ autoImport: false }).where(eq(githubRepoConnection.id, conn.proj))
      }
    })
  })
})
