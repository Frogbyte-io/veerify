import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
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
import { setUserTokenSource } from '../../server/services/github/actor-token'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { clearEtagCache } from '../../server/services/github/issues-api'
import { connectionLabelMap, setLabelMapping } from '../../server/services/github/labels'
import { resetQuotas } from '../../server/services/github/quota'
import { clearLabelCache } from '../../server/services/github/sync-outbound'
import { runDueSyncOps } from '../../server/services/github/sync-worker'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { createLabel } from '../../server/services/tasks/labels'
import { createTask, updateTask } from '../../server/services/tasks/tasks'
import { stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { fakeGithub, type FakeIssue, type FakeRepo } from '../helpers/github-fake'
import { taskFixture } from './task-fixtures'

/**
 * Stage 08B, Tasks 2 and 3: mapped labels sync both ways on linked issues. Inbound, only mapped labels follow GitHub
 * (with `source: github` activity) and the task's other labels stay; imports take the mapped labels. Outbound, a
 * mapped label change queues `issue_labels`, which adds or removes that label by node id (the acting user's token when
 * Veerify has one); unmapped labels never reach GitHub; the echo changes nothing. The `label` webhook keeps mappings in
 * step with renames and deletes; a label GitHub no longer resolves drops its mapping.
 */
describe('GitHub label sync (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_labelsync')
  const base = randomInt(1e12, 2 ** 46)
  const installationId = base
  const rowId = randomUUID()
  const repoId = base + 10
  const gh = { owner: { id: base + 100, login: 'owner-gh' } }
  let config: GithubAppConfig
  let github: ReturnType<typeof fakeGithub>
  let repo: FakeRepo
  let connectionId = ''
  let idBase = base + 5000
  let nextNumber = 1
  const deliveries: string[] = []
  const tokens = new Map<string, string>()
  const proj = () => ({ id: fx.proj.id, organizationId: fx.orgId })
  /** Tasks labels mapped to `bug` and `frontend`; `docs` stays unmapped on both sides. */
  const labels = { bug: '', frontend: '', local: '' }

  const runWorker = () => runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 20_000 })
  /** GraphQL label mutations sent (not the label lookups mapping changes make). */
  const labelMutations = () =>
    github
      .writes()
      .filter(
        (call) => call.path === '/graphql' && /LabelsToLabelable|LabelsFromLabelable/.test(String(call.body?.query))
      )

  function payloadOf(issue: FakeIssue) {
    return {
      ...issue,
      labels: issue.labels.map((label) => ({ ...github.labelOf(repo, label.name) })),
    }
  }

  function deliver(event: string, payload: Record<string, unknown>, install = installationId) {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event,
      payload: {
        installation: { id: install },
        repository: { id: repoId, full_name: repo.full_name, visibility: 'public' },
        sender: gh.owner,
        ...payload,
      },
    })
  }

  /** Changes the issue on GitHub (a new `updated_at`) and delivers it. */
  function changeOnGithub(issue: FakeIssue, action: string, change: (issue: FakeIssue) => void) {
    change(issue)
    issue.updated_at = github.tick()
    return deliver('issues', { action, issue: payloadOf(issue) })
  }

  async function linkedTask(title = `Task ${randomUUID().slice(0, 8)}`, issueLabels: string[] = []) {
    const issue = github.addIssue(repo, { title, body: '', labels: issueLabels.map((name) => ({ name })) })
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
      remoteUpdatedAt: new Date(issue.updated_at),
    })
    return { taskId: created.id, issue }
  }

  async function labelNamesOf(taskId: string) {
    const rows = await db
      .select({ name: taskLabel.name })
      .from(taskLabelAssignment)
      .innerJoin(taskLabel, eq(taskLabel.id, taskLabelAssignment.labelId))
      .where(eq(taskLabelAssignment.taskId, taskId))
    return rows.map((row) => row.name).sort()
  }

  async function labelActivity(taskId: string) {
    return db
      .select()
      .from(taskActivity)
      .where(and(eq(taskActivity.taskId, taskId), eq(taskActivity.kind, 'labels_changed')))
  }

  async function opsOf(taskId: string) {
    return (await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))).map((op) => op.kind)
  }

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
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId: fx.proj.id,
      installationRowId: rowId,
      repoId,
      repoFullName: 'acme/web',
      isDefault: true,
      autoImport: true,
      repoVisibility: 'public',
    })
    const now = new Date()
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(gh.owner.id),
      providerId: 'github',
      userId: fx.ownerId,
      createdAt: now,
      updatedAt: now,
    })
    await db.update(user).set({ githubLogin: gh.owner.login }).where(eq(user.id, fx.ownerId))
    setUserTokenSource(async (userId) => tokens.get(userId) ?? null)
    labels.local = (await createLabel(fx.proj.id, fx.ownerId, { name: 'Local only' })).id
  })

  beforeEach(async () => {
    github = fakeGithub({ users: [gh.owner], idBase })
    repo = github.addRepo({ id: repoId, full_name: 'acme/web' })
    repo.nextNumber = nextNumber
    for (const name of ['bug', 'frontend', 'docs']) github.addLabel(repo, name)
    resetQuotas()
    clearEtagCache()
    clearLabelCache()
    tokens.clear()
    await db
      .update(githubRepoConnection)
      .set({ syncDirection: 'both' })
      .where(eq(githubRepoConnection.id, connectionId))
    await db.delete(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
    labels.bug = (
      await setLabelMapping(config, proj(), fx.ownerId, connectionId, github.labelOf(repo, 'bug').id, 'create')
    ).taskLabelId!
    labels.frontend = (
      await setLabelMapping(config, proj(), fx.ownerId, connectionId, github.labelOf(repo, 'frontend').id, 'create')
    ).taskLabelId!
    await db.delete(githubSyncOp).where(eq(githubSyncOp.kind, 'issue_read'))
  })

  afterEach(async () => {
    nextNumber = repo.nextNumber + 1
    idBase += 100_000
    vi.unstubAllGlobals()
    await db.delete(githubSyncOp)
  })

  afterAll(async () => {
    setUserTokenSource(null)
    vi.unstubAllEnvs()
    if (deliveries.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    }
    await fx.teardown()
  })

  describe('inbound', () => {
    it('a mapped label added or removed on GitHub changes the task, with GitHub as the source', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.local] })
      await db.delete(githubSyncOp)
      await changeOnGithub(issue, 'labeled', (item) => item.labels.push({ name: 'bug' }, { name: 'docs' }))
      // `docs` is not mapped; the task's own label stays.
      expect(await labelNamesOf(taskId)).toEqual(['Local only', 'bug'])
      const added = (await labelActivity(taskId)).find((row) => (row.data as { added?: string[] }).added?.[0] === 'bug')
      expect(added?.data).toMatchObject({ added: ['bug'], removed: [], source: 'github', login: 'owner-gh' })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([github.labelOf(repo, 'bug').id])
      // Nothing to send back.
      expect(await opsOf(taskId)).not.toContain('issue_labels')

      await changeOnGithub(issue, 'unlabeled', (item) => {
        item.labels = item.labels.filter((label) => label.name !== 'bug')
      })
      expect(await labelNamesOf(taskId)).toEqual(['Local only'])
    })

    it('an unmapped label changes nothing on the task', async () => {
      const { taskId, issue } = await linkedTask()
      const before = (await labelActivity(taskId)).length
      await changeOnGithub(issue, 'labeled', (item) => item.labels.push({ name: 'docs' }))
      expect(await labelNamesOf(taskId)).toEqual([])
      expect((await labelActivity(taskId)).length).toBe(before)
    })

    it('an imported issue gets its mapped labels', async () => {
      const issue = github.addIssue(repo, {
        title: 'Imported with labels',
        labels: [{ name: 'bug' }, { name: 'docs' }],
        assignees: [{ ...gh.owner, avatar_url: null }],
      })
      await deliver('issues', { action: 'opened', issue: payloadOf(issue) })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.issueNodeId, issue.node_id))
      expect(await labelNamesOf(link!.taskId)).toEqual(['bug'])
      expect(link!.snapLabels).toEqual([github.labelOf(repo, 'bug').id])
    })

    it('a GitHub → Veerify only repository takes GitHub’s mapped labels, keeps the task’s own and queues nothing', async () => {
      const { taskId, issue } = await linkedTask()
      await db
        .update(githubRepoConnection)
        .set({ syncDirection: 'from_github' })
        .where(eq(githubRepoConnection.id, connectionId))
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      expect(await opsOf(taskId)).not.toContain('issue_labels')
      await changeOnGithub(issue, 'labeled', (item) => item.labels.push({ name: 'bug' }))
      // The task's `frontend` never reached GitHub: it stays (labels merge as sets, as assignees do).
      expect(await labelNamesOf(taskId)).toEqual(['bug', 'frontend'])
      expect(await opsOf(taskId)).not.toContain('issue_labels')
      expect(issue.labels.map((label) => label.name)).toEqual(['bug'])
    })

    it('mapping a label in a one-way repository keeps it on tasks whose issue lacks it', async () => {
      const { taskId } = await linkedTask()
      const docsLabel = await createLabel(fx.proj.id, fx.ownerId, { name: 'Docs (one-way)' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [docsLabel.id] })
      await db
        .update(githubRepoConnection)
        .set({ syncDirection: 'from_github' })
        .where(eq(githubRepoConnection.id, connectionId))
      await setLabelMapping(config, proj(), fx.ownerId, connectionId, github.labelOf(repo, 'docs').id, {
        labelId: docsLabel.id,
      })
      await runWorker()
      expect(await labelNamesOf(taskId)).toEqual(['Docs (one-way)'])
    })
  })

  describe('outbound', () => {
    it('adding a mapped label sends one add with its node id and records the snapshot; the echo changes nothing', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      expect(await opsOf(taskId)).toContain('issue_labels')
      await runWorker()
      expect(issue.labels.map((label) => label.name)).toEqual(['bug'])
      const mutations = labelMutations()
      expect(mutations).toHaveLength(1)
      expect(mutations[0]!.body.query).toContain('addLabelsToLabelable')
      expect(mutations[0]!.body.variables).toEqual({
        labelableId: issue.node_id,
        labelIds: [github.labelOf(repo, 'bug').node_id],
      })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link).toMatchObject({ snapLabels: [github.labelOf(repo, 'bug').id], labelsInFlight: null })
      const activity = (await labelActivity(taskId)).length
      await deliver('issues', { action: 'labeled', issue: payloadOf(issue) })
      expect(await labelNamesOf(taskId)).toEqual(['bug'])
      expect((await labelActivity(taskId)).length).toBe(activity)
      expect(await opsOf(taskId)).not.toContain('issue_labels')
    })

    it('removing a mapped label sends one remove', async () => {
      const { taskId, issue } = await linkedTask('Remove me', ['bug', 'docs'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      await runWorker()
      github.reset()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [labels.bug] })
      await runWorker()
      const mutations = labelMutations()
      expect(mutations.map((call) => call.body.query.includes('removeLabelsFromLabelable'))).toEqual([true])
      // The unmapped GitHub label stays.
      expect(issue.labels.map((label) => label.name)).toEqual(['docs'])
    })

    it('an unmapped task label queues nothing and never reaches GitHub', async () => {
      const { taskId, issue } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.local] })
      expect(await opsOf(taskId)).not.toContain('issue_labels')
      await runWorker()
      expect(issue.labels).toEqual([])
      expect(labelMutations()).toEqual([])
    })

    it('uses the acting person’s token when Veerify has one', async () => {
      tokens.set(fx.ownerId, `ghu_${gh.owner.login}`)
      const { taskId } = await linkedTask()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      const [mutation] = labelMutations()
      expect(mutation!.as).toBe(`user:${gh.owner.login}`)
    })

    it('a label GitHub no longer resolves drops its mapping without retrying', async () => {
      const { taskId, issue } = await linkedTask()
      const bugId = github.labelOf(repo, 'bug').id
      // Deleted on GitHub; the `label` delivery was missed.
      github.deleteLabel(repo, 'bug')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      await runWorker()
      const mappings = await db
        .select()
        .from(githubLabelMapping)
        .where(eq(githubLabelMapping.connectionId, connectionId))
      expect(mappings.some((row) => row.githubLabelId === bugId)).toBe(false)
      expect(await opsOf(taskId)).not.toContain('issue_labels')
      expect(issue.labels).toEqual([])
      // The Veerify label stays on the task.
      expect(await labelNamesOf(taskId)).toEqual(['bug'])
    })

    it('a newly mapped label ends in the union of both sides', async () => {
      const { taskId, issue } = await linkedTask('Union', ['docs'])
      const docsLabel = await createLabel(fx.proj.id, fx.ownerId, { name: 'Documentation' })
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      await runWorker()
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [docsLabel.id] })
      // Mapping `docs` (on the issue) to `Documentation` (on the task): the read that follows keeps both.
      await setLabelMapping(config, proj(), fx.ownerId, connectionId, github.labelOf(repo, 'docs').id, {
        labelId: docsLabel.id,
      })
      await runWorker()
      expect(issue.labels.map((label) => label.name).sort()).toEqual(['bug', 'docs'])
      expect(await labelNamesOf(taskId)).toEqual(['Documentation', 'bug'])
    })
  })

  describe('review fixes', () => {
    it('a GitHub label the task has no room for is never removed from GitHub by a push', async () => {
      const { taskId, issue } = await linkedTask('Full task', ['frontend'])
      const fillers: string[] = []
      for (let index = 0; index < 19; index++) {
        fillers.push(
          (await createLabel(fx.proj.id, fx.ownerId, { name: `Filler ${index} ${randomUUID().slice(0, 4)}` })).id
        )
      }
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: fillers })
      // 19 local labels; GitHub has `frontend`, and the task gets `bug` (20 labels, no room for `frontend`).
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      await runWorker()
      expect(issue.labels.map((label) => label.name).sort()).toEqual(['bug', 'frontend'])
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([github.labelOf(repo, 'bug').id])
      // Read again: `frontend` still does not fit, and stays on GitHub.
      await db.insert(githubSyncOp).values({ id: randomUUID(), kind: 'issue_read', taskId }).onConflictDoNothing()
      await runWorker()
      expect(issue.labels.map((label) => label.name).sort()).toEqual(['bug', 'frontend'])
      expect((await labelNamesOf(taskId)).includes('frontend')).toBe(false)
    })

    it('a label removed in Veerify while its add is on its way is removed again, even after an unrelated edit', async () => {
      const { taskId, issue } = await linkedTask('Racing')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      github.beforeAnswer(
        (call) => call.path === '/graphql' && String(call.body?.query).includes('addLabelsToLabelable'),
        async () => {
          // The person takes it off again, and a title edit on GitHub is delivered, before GitHub answers.
          await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [labels.bug] })
          await changeOnGithub(issue, 'edited', (item) => {
            item.title = 'Racing, renamed on GitHub'
          })
        }
      )
      await runWorker()
      await runWorker()
      expect(issue.labels.map((label) => label.name)).toEqual([])
      expect(await labelNamesOf(taskId)).toEqual([])
    })

    it('an issue gone before the label write is read again, not refused', async () => {
      const { taskId, issue } = await linkedTask('Vanishing')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      github.beforeAnswer(
        (call) => call.path === '/graphql' && String(call.body?.query).includes('addLabelsToLabelable'),
        () => {
          repo.issues.delete(issue.number)
        }
      )
      await runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 2_000 })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.syncError ?? null).not.toBe('GitHub could not find a mapped label')
      expect(link!.labelsInFlight).toBeNull()
      // The read that followed found the issue gone: the link shows it, as for any deleted issue.
      expect(link!.state).toBe('broken')
      // The mapping stays.
      const mappings = await db
        .select()
        .from(githubLabelMapping)
        .where(eq(githubLabelMapping.connectionId, connectionId))
      expect(mappings.map((row) => row.taskLabelId).sort()).toEqual([labels.bug, labels.frontend].sort())
    })

    it('an add GitHub confirmed is recorded even when the remove after it fails', async () => {
      const { taskId, issue } = await linkedTask('Partial', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      // The task swaps `frontend` for `bug`; `frontend` is deleted on GitHub right before the remove reaches it.
      github.beforeAnswer(
        (call) => call.path === '/graphql' && String(call.body?.query).includes('removeLabelsFromLabelable'),
        () => {
          github.deleteLabel(repo, 'frontend')
        }
      )
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug], removeLabelIds: [labels.frontend] })
      await runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 2_000 })
      expect(issue.labels.map((label) => label.name)).toEqual(['bug'])
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toContain(github.labelOf(repo, 'bug').id)
      expect(link!.labelsInFlight).toBeNull()
    })

    it('a late answer never undoes a newer change to the same label', async () => {
      const { taskId, issue } = await linkedTask('Late answer')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      github.afterApplied(
        (call) => call.path === '/graphql' && String(call.body?.query).includes('addLabelsToLabelable'),
        async () => {
          // Before the answer is written back: its echo, then someone removes `bug` on GitHub, then the person adds it
          // again in Veerify.
          await deliver('issues', { action: 'labeled', issue: payloadOf(issue) })
          await changeOnGithub(issue, 'unlabeled', (item) => {
            item.labels = item.labels.filter((label) => label.name !== 'bug')
          })
          await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
        }
      )
      await runWorker()
      await runWorker()
      // The person's latest add wins: on the task and on GitHub.
      expect(await labelNamesOf(taskId)).toEqual(['bug'])
      expect(issue.labels.map((label) => label.name)).toEqual(['bug'])
    })

    it('an add whose answer was lost keeps its marker, so its echo does not undo a removal made meanwhile', async () => {
      const { taskId, issue } = await linkedTask('Lost answer')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      const isAdd = (call: { path: string; body?: any }) =>
        call.path === '/graphql' && String(call.body?.query).includes('addLabelsToLabelable')
      github.beforeAnswer(isAdd, async () => {
        await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [labels.bug] })
      })
      // GitHub applies the add; the answer never arrives.
      github.failNext(isAdd, 0, { apply: true })
      await runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 2_000 })
      // The echo of the add (whenever it arrives) reads as agreed: the person's removal stands and is sent.
      await deliver('issues', { action: 'labeled', issue: payloadOf(issue) })
      expect(await labelNamesOf(taskId)).toEqual([])
      await runDueSyncOps({ now: () => new Date(Date.now() + 30 * 60_000), budgetMs: 5_000 })
      expect(issue.labels).toEqual([])
    })

    it('a retry with the installation token never sends again what GitHub already answered', async () => {
      tokens.set(fx.ownerId, `ghu_${gh.owner.login}`)
      const { taskId } = await linkedTask('Fallback', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      github.reset()
      github.failNext(
        (call) =>
          call.path === '/graphql' &&
          String(call.body?.query).includes('removeLabelsFromLabelable') &&
          call.as.startsWith('user:'),
        403
      )
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug], removeLabelIds: [labels.frontend] })
      await runWorker()
      const adds = labelMutations().filter((call) => String(call.body.query).includes('addLabelsToLabelable'))
      expect(adds).toHaveLength(1)
      expect(labelMutations().filter((call) => call.as === 'installation')).toHaveLength(1)
    })

    it('a remove that was never sent leaves no marker behind', async () => {
      const { taskId } = await linkedTask('Swap', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      // The add times out before reaching GitHub; the remove after it is never sent.
      github.failNext(
        (call) => call.path === '/graphql' && String(call.body?.query).includes('addLabelsToLabelable'),
        0
      )
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug], removeLabelIds: [labels.frontend] })
      await runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 2_000 })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.labelsInFlight?.remove ?? []).toEqual([])
    })

    it('a removal a cut-short answer cannot prove stays open, so a re-add in Veerify is not undone', async () => {
      // `docs` (unmapped) stays on the issue, so the answer's empty list is cut short (totalCount 1), not complete.
      const { taskId, issue } = await linkedTask('Cut short', ['bug', 'docs'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      await runWorker()
      github.options.labelAnswerCap = 0
      await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [labels.bug] })
      await runDueSyncOps({ now: () => new Date(Date.now() + 10_000), budgetMs: 2_000 })
      github.options.labelAnswerCap = Infinity
      expect(issue.labels.map((label) => label.name)).toEqual(['docs'])
      // Not proven by the answer: the removal stayed in the marker, and the read it queued settled it.
      // Added back in Veerify before any read settled the removal: it goes back to GitHub, and stays on the task.
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug] })
      await runDueSyncOps({ now: () => new Date(Date.now() + 30 * 60_000), budgetMs: 5_000 })
      expect(await labelNamesOf(taskId)).toEqual(['bug'])
      expect(issue.labels.map((label) => label.name).sort()).toEqual(['bug', 'docs'])
    })

    it('a mapped label renamed on GitHub into a type label (delivery missed) is never pushed', async () => {
      const { taskId, issue } = await linkedTask('Missed rename', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      github.renameLabel(repo, 'frontend', 'type:bug')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [labels.frontend] })
      await runWorker()
      expect(issue.labels.map((label) => label.name)).toEqual(['type:bug'])
      expect(labelMutations().filter((call) => String(call.body.query).includes('removeLabelsFromLabelable'))).toEqual(
        []
      )
      // Added back in Veerify: GitHub is asked first, the stale mapping goes, nothing is sent.
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      expect(labelMutations()).toHaveLength(0)
      expect(issue.labels.map((label) => label.name)).toEqual(['type:bug'])
      const mappings = await db
        .select()
        .from(githubLabelMapping)
        .where(eq(githubLabelMapping.connectionId, connectionId))
      // GitHub confirmed the rename (by node id): the mapping is gone.
      expect(mappings.map((row) => row.taskLabelId)).toEqual([labels.bug])
    })

    it('a push that fails part way waits for its backoff instead of retrying at once', async () => {
      const { taskId } = await linkedTask('Half done', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      github.reset()
      const isRemove = (call: { path: string; body?: any }) =>
        call.path === '/graphql' && String(call.body?.query).includes('removeLabelsFromLabelable')
      github.failNext(isRemove, 502)
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug], removeLabelIds: [labels.frontend] })
      await runWorker()
      expect(github.calls.filter((call) => isRemove(call))).toHaveLength(1)
      const ops = await db.select().from(githubSyncOp).where(eq(githubSyncOp.taskId, taskId))
      expect(ops.find((op) => op.kind === 'issue_labels')?.lastStatus).toBe(502)
    })

    it('a missed rename into a type label never takes the Tasks label off the task', async () => {
      const { taskId, issue } = await linkedTask('Renamed away', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      github.renameLabel(repo, 'frontend', 'type:bug')
      // No `label` delivery; the next issue delivery carries the new name.
      await changeOnGithub(issue, 'edited', (item) => {
        item.title = 'Renamed away, edited'
      })
      expect(await labelNamesOf(taskId)).toEqual(['frontend'])
      const mappings = await db
        .select()
        .from(githubLabelMapping)
        .where(eq(githubLabelMapping.connectionId, connectionId))
      // Nothing is deleted on a payload's word: the frontend mapping stays, suspended until GitHub confirms the label.
      expect(mappings.map((row) => [row.taskLabelId, row.verifiedAt === null]).sort()).toEqual(
        [
          [labels.bug, false],
          [labels.frontend, true],
        ].sort()
      )
    })

    it('the echo of a half-done push does not retry it before its backoff', async () => {
      const { taskId, issue } = await linkedTask('Echo backoff', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      github.reset()
      const isRemove = (call: { path: string; body?: any }) =>
        call.path === '/graphql' && String(call.body?.query).includes('removeLabelsFromLabelable')
      github.failNext(isRemove, 502)
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug], removeLabelIds: [labels.frontend] })
      await runWorker()
      // The add's echo arrives: the removal still waits for its backoff.
      await deliver('issues', { action: 'labeled', issue: payloadOf(issue) })
      await runWorker()
      expect(github.calls.filter((call) => isRemove(call))).toHaveLength(1)
    })

    it('an echo arriving while the failing request is on its way does not cut its backoff short', async () => {
      const { taskId, issue } = await linkedTask('Early echo', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      github.reset()
      const isRemove = (call: { path: string; body?: any }) =>
        call.path === '/graphql' && String(call.body?.query).includes('removeLabelsFromLabelable')
      github.beforeAnswer(isRemove, async () => {
        // The add went through; its echo arrives before the remove answers.
        await deliver('issues', { action: 'labeled', issue: payloadOf(issue) })
      })
      github.failNext(isRemove, 502)
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.bug], removeLabelIds: [labels.frontend] })
      await runWorker()
      expect(github.calls.filter((call) => isRemove(call))).toHaveLength(1)
    })

    it('after a missed rename into a type label, removing it from another issue keeps that task’s label', async () => {
      const first = await linkedTask('Rename seen here', ['frontend'])
      const second = await linkedTask('Rename removed here', ['frontend'])
      for (const item of [first, second]) {
        await updateTask(fx.proj.id, item.taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      }
      await runWorker()
      github.renameLabel(repo, 'frontend', 'type:bug')
      // No `label` delivery. Issue A is edited (its payload shows the new name); later `type:bug` leaves issue B.
      await changeOnGithub(first.issue, 'edited', (item) => {
        item.title = 'Rename seen here, edited'
      })
      await changeOnGithub(second.issue, 'unlabeled', (item) => {
        item.labels = []
      })
      expect(await labelNamesOf(first.taskId)).toEqual(['frontend'])
      expect(await labelNamesOf(second.taskId)).toEqual(['frontend'])
      await runWorker()
      expect(await labelNamesOf(second.taskId)).toEqual(['frontend'])
      expect((await connectionLabelMap(db, connectionId)).rows.map((row) => row.taskLabelId)).toEqual([labels.bug])
    })

    it('the first event after a missed rename, an unlabeled of that label, keeps the Tasks label', async () => {
      const { taskId, issue } = await linkedTask('First event', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      const renamed = github.renameLabel(repo, 'frontend', 'type:bug')
      // No `label` delivery; the first issue event removes the label, and names it in its own `label` field.
      issue.labels = []
      issue.updated_at = github.tick()
      await deliver('issues', { action: 'unlabeled', issue: payloadOf(issue), label: { ...renamed } })
      expect(await labelNamesOf(taskId)).toEqual(['frontend'])
      expect((await connectionLabelMap(db, connectionId)).rows.map((row) => row.taskLabelId)).toEqual([labels.bug])
    })

    it('a suspended mapping confirmed again keeps its snapshot, so a removal made meanwhile is not undone', async () => {
      const { taskId, issue } = await linkedTask('Resumed', ['frontend'])
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      // Renamed into a type label and back on GitHub; the first rename's delivery suspends the mapping.
      const renamed = github.renameLabel(repo, 'frontend', 'type:bug')
      await deliver('label', { action: 'edited', label: { ...renamed }, changes: { name: { from: 'frontend' } } })
      github.renameLabel(repo, 'type:bug', 'frontend')
      // Removed in Veerify while the mapping is suspended.
      await updateTask(fx.proj.id, taskId, fx.ownerId, { removeLabelIds: [labels.frontend] })
      await runDueSyncOps({ now: () => new Date(Date.now() + 30 * 60_000), budgetMs: 5_000 })
      expect(await labelNamesOf(taskId)).toEqual([])
      expect(issue.labels).toEqual([])
    })

    it('snapshot entries of labels not mapped here go, unless their mapping is suspended', async () => {
      const { taskId, issue } = await linkedTask('Foreign entries')
      const foreign = 9_999_999_999
      await db
        .update(taskGithubIssue)
        .set({ snapLabels: [foreign] })
        .where(eq(taskGithubIssue.taskId, taskId))
      await changeOnGithub(issue, 'edited', (item) => {
        item.title = 'Foreign entries, edited'
      })
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([])
      // A suspended mapping's entry stays.
      const frontendId = github.labelOf(repo, 'frontend').id
      await db
        .update(githubLabelMapping)
        .set({ verifiedAt: null, suspendedAt: new Date() })
        .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.githubLabelId, frontendId)))
      await db
        .update(taskGithubIssue)
        .set({ snapLabels: [frontendId] })
        .where(eq(taskGithubIssue.taskId, taskId))
      await changeOnGithub(issue, 'edited', (item) => {
        item.title = 'Foreign entries, edited again'
      })
      const [kept] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(kept!.snapLabels).toEqual([frontendId])
    })

    it('a mapping cannot change while a push of its label is on its way', async () => {
      const { taskId } = await linkedTask('In flight')
      const bugId = github.labelOf(repo, 'bug').id
      await db
        .update(taskGithubIssue)
        .set({ labelsInFlight: { add: [bugId], remove: [] } })
        .where(eq(taskGithubIssue.taskId, taskId))
      // A marker left behind by a push that ended blocks nothing.
      await setLabelMapping(config, proj(), fx.ownerId, connectionId, bugId, { labelId: labels.bug })
      // While its push exists, the mapping cannot change.
      await db
        .insert(githubSyncOp)
        .values({ id: randomUUID(), kind: 'issue_labels', taskId, notBefore: new Date(Date.now() + 3_600_000) })
      await expect(setLabelMapping(config, proj(), fx.ownerId, connectionId, bugId, 'none')).rejects.toMatchObject({
        statusCode: 409,
      })
      await db.update(taskGithubIssue).set({ labelsInFlight: null }).where(eq(taskGithubIssue.taskId, taskId))
    })

    it('a label renamed on GitHub into a type label is no longer mapped', async () => {
      const renamed = github.renameLabel(repo, 'frontend', 'type:bug')
      await deliver('label', { action: 'edited', label: renamed, changes: { name: { from: 'frontend' } } })
      // Suspended at once; the repository read that follows asks GitHub and removes it.
      expect((await connectionLabelMap(db, connectionId)).rows.map((row) => row.taskLabelId)).toEqual([labels.bug])
      await runWorker()
      const mappings = await db
        .select()
        .from(githubLabelMapping)
        .where(eq(githubLabelMapping.connectionId, connectionId))
      expect(mappings.map((row) => row.taskLabelId)).toEqual([labels.bug])
    })
  })

  describe('missed or late label webhooks (#219)', () => {
    const isLookup = (call: { path: string; body?: any }) =>
      call.path === '/graphql' && String(call.body?.query).includes('VeerifyLabelNodes')
    const isAdd = (call: { path: string; body?: any }) =>
      call.path === '/graphql' && String(call.body?.query).includes('addLabelsToLabelable')
    const mappingOf = async (name: 'bug' | 'frontend') => {
      const [row] = await db
        .select()
        .from(githubLabelMapping)
        .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.taskLabelId, labels[name])))
      return row
    }
    const queueRead = (taskId: string) =>
      db.insert(githubSyncOp).values({ id: randomUUID(), kind: 'issue_read', taskId, notBefore: new Date(0) })

    async function syncedTask(title: string) {
      const linked = await linkedTask(title, ['frontend'])
      await updateTask(fx.proj.id, linked.taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      await runWorker()
      await db.delete(githubSyncOp)
      github.reset()
      return linked
    }

    it('a label deleted on GitHub (delivery missed) stays on the task when the issue is read', async () => {
      const { taskId, issue } = await syncedTask('Deleted, then read')
      github.deleteLabel(repo, 'frontend')
      issue.updated_at = github.tick()
      await queueRead(taskId)
      await runWorker()
      expect(await labelNamesOf(taskId)).toEqual(['frontend'])
      expect(await mappingOf('frontend')).toBeUndefined()
    })

    it('a label that still exists is taken off the task when a read no longer shows it', async () => {
      const { taskId, issue } = await syncedTask('Removed, then read')
      issue.labels = []
      issue.updated_at = github.tick()
      await queueRead(taskId)
      await runWorker()
      expect(await labelNamesOf(taskId)).toEqual([])
      expect(await mappingOf('frontend')).toBeDefined()
    })

    it('a read waits when GitHub cannot say whether a missing label still exists', async () => {
      const { taskId, issue } = await syncedTask('Lookup fails')
      issue.labels = []
      issue.updated_at = github.tick()
      github.failNext(isLookup, 502)
      await queueRead(taskId)
      await runWorker()
      expect(await labelNamesOf(taskId)).toEqual(['frontend'])
      expect(await opsOf(taskId)).toContain('issue_read')
    })

    it('a renamed label removed in the same second as the last change keeps the Tasks label', async () => {
      const { taskId, issue } = await syncedTask('Same second')
      // Something else is applied first, so the removal ties its `updated_at`.
      await changeOnGithub(issue, 'edited', (item) => {
        item.title = 'Same second, edited'
      })
      const renamed = github.renameLabel(repo, 'frontend', 'type:bug')
      issue.labels = []
      await deliver('issues', { action: 'unlabeled', issue: payloadOf(issue), label: { ...renamed } })
      expect(await opsOf(taskId)).toContain('issue_read')
      await runWorker()
      expect(await labelNamesOf(taskId)).toEqual(['frontend'])
      expect(await mappingOf('frontend')).toBeUndefined()
    })

    it('a reserved name seen on a connection that never mapped the label suspends the other connections', async () => {
      const { issue } = await linkedTask('Seen elsewhere', ['frontend'])
      const frontendId = github.labelOf(repo, 'frontend').id
      // The issue's project maps nothing; another project of the workspace maps `frontend`.
      const siblingId = randomUUID()
      await db.insert(githubRepoConnection).values({
        id: siblingId,
        projectId: fx.other.id,
        installationRowId: rowId,
        repoId,
        repoFullName: 'acme/web',
        repoVisibility: 'public',
      })
      try {
        const siblingLabel = await createLabel(fx.other.id, fx.ownerId, { name: `Sibling ${randomUUID()}` })
        const { id: _id, ...mapping } = (await mappingOf('frontend'))!
        await db
          .insert(githubLabelMapping)
          .values({ ...mapping, id: randomUUID(), connectionId: siblingId, taskLabelId: siblingLabel.id })
        await db.delete(githubLabelMapping).where(eq(githubLabelMapping.connectionId, connectionId))
        github.renameLabel(repo, 'frontend', 'type:bug')
        await changeOnGithub(issue, 'edited', (item) => {
          item.title = 'Seen elsewhere, edited'
        })
        const [row] = await db
          .select()
          .from(githubLabelMapping)
          .where(and(eq(githubLabelMapping.connectionId, siblingId), eq(githubLabelMapping.githubLabelId, frontendId)))
        expect(row).toMatchObject({ verifiedAt: null })
        expect(row!.suspendedAt).not.toBeNull()
      } finally {
        await db.delete(githubRepoConnection).where(eq(githubRepoConnection.id, siblingId))
      }
    })

    it('a name stored while a push asks GitHub is not overwritten, and the push still goes out', async () => {
      const { taskId, issue } = await linkedTask('Renamed twice')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend] })
      github.reset()
      github.renameLabel(repo, 'frontend', 'web')
      github.afterApplied(isLookup, async () => {
        // GitHub answered `web`; before that is stored, the label is renamed again and its delivery applied.
        const newest = github.renameLabel(repo, 'web', 'website')
        await deliver('label', { action: 'edited', label: { ...newest }, changes: { name: { from: 'web' } } })
      })
      // The push looks again a moment later, with the newest name.
      await runWorker()
      await db.update(githubSyncOp).set({ notBefore: new Date(0) })
      await runWorker()
      expect(issue.labels.map((label) => label.name)).toEqual(['website'])
      expect((await mappingOf('frontend'))!.githubLabelName).toBe('website')
    })

    it('a name stored while a new mapping is being confirmed wins, and the mapping is confirmed', async () => {
      const docsId = github.labelOf(repo, 'docs').id
      github.reset()
      github.renameLabel(repo, 'docs', 'guides')
      github.afterApplied(isLookup, async () => {
        const newest = github.renameLabel(repo, 'guides', 'manual')
        await deliver('label', { action: 'edited', label: { ...newest }, changes: { name: { from: 'guides' } } })
      })
      const { taskLabelId } = await setLabelMapping(config, proj(), fx.ownerId, connectionId, docsId, 'create')
      const [row] = await db
        .select()
        .from(githubLabelMapping)
        .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.taskLabelId, taskLabelId!)))
      expect(row!.githubLabelName).toBe('manual')
      expect(row!.verifiedAt).not.toBeNull()
    })

    it('a label renamed into a priority while it is being added is taken off the issue again', async () => {
      const { taskId, issue } = await linkedTask('Renamed in flight')
      await updateTask(fx.proj.id, taskId, fx.ownerId, { addLabelIds: [labels.frontend, labels.bug] })
      github.reset()
      github.beforeAnswer(isAdd, () => {
        github.renameLabel(repo, 'frontend', 'priority:urgent')
      })
      await runWorker()
      expect(issue.labels.map((label) => label.name)).toEqual(['bug'])
      expect(await mappingOf('frontend')).toBeUndefined()
      await db.update(githubSyncOp).set({ notBefore: new Date(0) })
      await runWorker()
      expect(issue.labels.map((label) => label.name)).toEqual(['bug'])
      expect(await labelNamesOf(taskId)).toEqual(['bug', 'frontend'])
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link).toMatchObject({ snapLabels: [github.labelOf(repo, 'bug').id], labelsInFlight: null })
      expect(await opsOf(taskId)).toEqual([])
    })
  })

  describe('label webhook', () => {
    it('a rename stores GitHub’s new name; the Tasks label keeps its own', async () => {
      const renamed = github.renameLabel(repo, 'bug', 'defect')
      await deliver('label', { action: 'edited', label: renamed, changes: { name: { from: 'bug' } } })
      const [mapping] = await db
        .select()
        .from(githubLabelMapping)
        .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.githubLabelId, renamed.id)))
      expect(mapping).toMatchObject({ githubLabelName: 'defect', taskLabelId: labels.bug })
      const [label] = await db.select().from(taskLabel).where(eq(taskLabel.id, labels.bug))
      expect(label!.name).toBe('bug')
    })

    it('a delete drops the mapping and the snapshot entry; the Tasks label and its tasks stay', async () => {
      const { taskId, issue } = await linkedTask()
      await changeOnGithub(issue, 'labeled', (item) => item.labels.push({ name: 'frontend' }))
      const deleted = github.deleteLabel(repo, 'frontend')
      await deliver('label', { action: 'deleted', label: deleted })
      const mappings = await db
        .select()
        .from(githubLabelMapping)
        .where(eq(githubLabelMapping.connectionId, connectionId))
      expect(mappings.map((row) => row.taskLabelId)).toEqual([labels.bug])
      const [link] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
      expect(link!.snapLabels).toEqual([])
      expect(await labelNamesOf(taskId)).toEqual(['frontend'])
    })

    it('a delivery from another workspace’s installation changes nothing', async () => {
      const otherInstallation = base + 50
      await db.insert(githubInstallation).values({
        id: randomUUID(),
        organizationId: fx.otherOrgId,
        installationId: otherInstallation,
        accountId: otherInstallation,
        accountLogin: 'elsewhere',
        accountType: 'Organization',
        repositorySelection: 'all',
      })
      try {
        const label = github.labelOf(repo, 'bug')
        await deliver('label', { action: 'deleted', label }, otherInstallation)
        const mappings = await db
          .select()
          .from(githubLabelMapping)
          .where(eq(githubLabelMapping.connectionId, connectionId))
        expect(mappings.map((row) => row.taskLabelId).sort()).toEqual([labels.bug, labels.frontend].sort())
      } finally {
        await db.delete(githubInstallation).where(eq(githubInstallation.installationId, otherInstallation))
      }
    })
  })
})
