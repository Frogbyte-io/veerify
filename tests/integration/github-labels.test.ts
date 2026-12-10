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
import { taskLabel } from '../../server/database/schema/tasks'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { listLabelMappings, mapAllByName, setLabelMapping } from '../../server/services/github/labels'
import { resetQuotas } from '../../server/services/github/quota'
import { updateConnection } from '../../server/services/github/repos'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { createLabel } from '../../server/services/tasks/labels'
import { createTask } from '../../server/services/tasks/tasks'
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
})
