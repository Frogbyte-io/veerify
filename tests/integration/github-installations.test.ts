import { randomInt, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member } from '../../server/database/schema/auth'
import {
  githubInstallation,
  githubInstallationState,
  githubRepoConnection,
  githubWebhookDelivery,
} from '../../server/database/schema/github'
import { readGithubAppConfig, type GithubAppConfig } from '../../server/services/github/config'
import { newInstallState, type InstallState } from '../../server/services/github/install-state'
import {
  acceptSetup,
  completeInstall,
  confirmInstallStep,
  confirmPendingInstall,
  describePendingInstall,
  finishVerifiedInstall,
  listInstallations,
  startInstall,
  unlinkInstallation,
} from '../../server/services/github/installations'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { mockGithubFetch, TEST_GITHUB_APP_ID, TEST_GITHUB_ENV } from '../helpers/github-mock'
import { taskFixture } from './task-fixtures'

const config = readGithubAppConfig(TEST_GITHUB_ENV) as GithubAppConfig
const REDIRECT = 'http://localhost:3000/api/github/app/authorize'
const APP_ID = Number(TEST_GITHUB_APP_ID)

/**
 * Fake GitHub: the user (`githubUserId`, default 555) can access `userInstallations`; `/app/installations/:id` knows
 * `appInstallations`; the user's membership of each organization account is `membership` (default active admin).
 */
function fakeGithub(options: {
  userInstallations: number[]
  appInstallations?: Record<number, object>
  code?: string
  githubUserId?: number
  membership?: { status?: number; state?: string; role?: string }
  /** Runs while GitHub answers the membership check (between the first admin check and the link). */
  duringGithubCheck?: () => Promise<void>
}) {
  const raw = (id: number) => ({
    id,
    app_id: APP_ID,
    account: { id: id + 1, login: `acct-${id}`, type: 'Organization' },
    repository_selection: 'selected',
    suspended_at: null,
  })
  const routes: Parameters<typeof mockGithubFetch>[0] = {
    'POST /login/oauth/access_token': (call) => ({
      body: call.body.code === (options.code ?? 'good-code') ? { access_token: 'ghu_user' } : { error: 'bad_code' },
    }),
    'GET /user/installations': (call) =>
      call.headers.Authorization === 'Bearer ghu_user'
        ? { body: { total_count: 1, installations: options.userInstallations.map(raw) } }
        : { status: 401 },
    'DELETE /applications/Iv23liTEST/token': { status: 204 },
    'GET /user': { body: { id: options.githubUserId ?? 555, login: 'octo' } },
  }
  const membership = { state: 'active', role: 'admin', ...options.membership }
  for (const id of options.userInstallations) {
    routes[`GET /app/installations/${id}`] = { body: { ...raw(id), ...(options.appInstallations?.[id] ?? {}) } }
    routes[`GET /user/memberships/orgs/acct-${id}`] = async () => {
      await options.duringGithubCheck?.()
      return membership.status
        ? { status: membership.status }
        : { body: { state: membership.state, role: membership.role, organization: { id: id + 1 } } }
    }
  }
  return mockGithubFetch(routes)
}

describe('GitHub App installations (real Postgres, fake GitHub)', () => {
  const fx = taskFixture('gh_install')
  const ids = Array.from({ length: 6 }, () => randomInt(1e12, 2 ** 47))

  function pending(userId: string, installationId?: number, organizationId = fx.orgId): InstallState {
    return { ...newInstallState({ userId, organizationId }), installationId, stage: 'link' }
  }

  async function rows(installationId: number) {
    return db.select().from(githubInstallation).where(eq(githubInstallation.installationId, installationId))
  }

  // Installations whose lifecycle webhooks arrive during the install flow (S12).
  const lifeIds = Array.from({ length: 4 }, () => randomInt(1e12, 2 ** 47))
  const deliveries: string[] = []

  function lifecycleWebhook(installationId: number, action: 'deleted' | 'suspend' | 'unsuspend') {
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    return handleWebhookDelivery({
      deliveryId,
      event: 'installation',
      payload: {
        action,
        installation: { id: installationId, suspended_at: action === 'suspend' ? '2026-12-07T10:00:00Z' : null },
      },
    })
  }

  beforeAll(fx.setup)
  afterAll(async () => {
    await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await db
      .delete(githubInstallationState)
      .where(inArray(githubInstallationState.installationId, [...ids, ...lifeIds]))
    await fx.teardown()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('links an installation the workspace admin can access on GitHub, and revokes the OAuth token', async () => {
    const { calls } = fakeGithub({ userInstallations: [ids[0]] })
    const state = pending(fx.ownerId, ids[0])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('connected')

    const [row] = await rows(ids[0])
    expect(row).toMatchObject({
      organizationId: fx.orgId,
      accountLogin: `acct-${ids[0]}`,
      accountType: 'Organization',
      repositorySelection: 'selected',
      suspendedAt: null,
      linkedByUserId: fx.ownerId,
    })
    const exchange = calls.find((c) => c.url.pathname === '/login/oauth/access_token')
    expect(exchange?.headers.Accept).toBe('application/json')
    expect(exchange?.body).toMatchObject({
      client_id: 'Iv23liTEST',
      redirect_uri: REDIRECT,
    })
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', body: { access_token: 'ghu_user' } })

    const listed = await listInstallations(fx.orgId, config)
    expect(listed).toContainEqual(
      expect.objectContaining({
        installationId: ids[0],
        suspended: false,
        settingsUrl: `https://github.invalid/organizations/acct-${ids[0]}/settings/installations/${ids[0]}`,
      })
    )
  })

  it('refuses an installation GitHub does not list for the user, and writes nothing', async () => {
    fakeGithub({ userInstallations: [ids[2]] })
    const state = pending(fx.ownerId, ids[1])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('denied')
    expect(await rows(ids[1])).toHaveLength(0)
  })

  it('refuses an organization installation unless the user is an active admin of that organization', async () => {
    for (const membership of [{ role: 'member' }, { state: 'pending' }, { status: 404 }, { status: 403 }]) {
      fakeGithub({ userInstallations: [ids[1]], membership })
      const state = pending(fx.ownerId, ids[1])
      await expect(
        completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
      ).resolves.toBe('denied')
    }
    expect(await rows(ids[1])).toHaveLength(0)
  })

  it('refuses a personal-account installation of another GitHub user', async () => {
    const personal = { account: { id: 777, login: 'someone-else', type: 'User' } }
    fakeGithub({ userInstallations: [ids[1]], appInstallations: { [ids[1]]: personal }, githubUserId: 555 })
    const state = pending(fx.ownerId, ids[1])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('denied')
    expect(await rows(ids[1])).toHaveLength(0)
  })

  it('never links a candidate from a Setup redirect without state until the user confirms it', async () => {
    // A forged cross-site navigation to the Setup URL swaps a candidate into the admin's pending flow.
    const { calls } = fakeGithub({ userInstallations: [ids[4]] })
    const started = { ...newInstallState({ userId: fx.ownerId, organizationId: fx.orgId }) }
    const setup = acceptSetup(started, fx.ownerId, { installation_id: String(ids[4]), setup_action: 'update' })
    expect(setup.kind).toBe('confirm')
    const waiting = (setup as { state: InstallState }).state

    await expect(
      completeInstall(config, waiting, fx.ownerId, { code: 'good-code', state: waiting.nonce }, REDIRECT)
    ).resolves.toBe('expired')
    expect(calls.filter((call) => call.url.pathname === '/login/oauth/access_token')).toHaveLength(0)
    expect(await rows(ids[4])).toHaveLength(0)

    // First step: only the target workspace, never the unverified candidate's GitHub account, and no GitHub call.
    await expect(describePendingInstall(waiting, fx.ownerId)).resolves.toEqual({
      step: 'start',
      flowId: waiting.flowId,
      workspaceName: 'gh_install org',
    })
    await expect(describePendingInstall(waiting, fx.memberId)).resolves.toBeNull()
    expect(calls).toHaveLength(0)
    await expect(finishVerifiedInstall(config, waiting, fx.ownerId, waiting.flowId)).resolves.toBe('expired')

    // Another tab swaps in another candidate after the page rendered: Continue with the shown flow id is refused.
    const swapped = acceptSetup(waiting, fx.ownerId, { installation_id: String(ids[2]) }) as { state: InstallState }
    expect(confirmPendingInstall(swapped.state, fx.ownerId, waiting.flowId)).toBeNull()

    // Continue: GitHub's OAuth check verifies the user but links nothing.
    const checking = confirmPendingInstall(waiting, fx.ownerId, waiting.flowId) as InstallState
    expect(checking.stage).toBe('checking')
    await expect(describePendingInstall(checking, fx.ownerId)).resolves.toBeNull()
    const result = await completeInstall(
      config,
      checking,
      fx.ownerId,
      { code: 'good-code', state: checking.nonce },
      REDIRECT
    )
    expect(result).toMatchObject({ verified: { stage: 'verified', installationId: ids[4] } })
    expect(await rows(ids[4])).toHaveLength(0)
    // The OAuth state of the confirmed candidate is not the one of the flow before it.
    await expect(
      completeInstall(config, checking, fx.ownerId, { code: 'good-code', state: waiting.nonce }, REDIRECT)
    ).resolves.toBe('expired')

    // Final step: the verified account is shown, and only Connect links it.
    const verified = (result as { verified: InstallState }).verified
    await expect(describePendingInstall(verified, fx.ownerId)).resolves.toEqual({
      step: 'final',
      flowId: verified.flowId,
      workspaceName: 'gh_install org',
      account: { login: `acct-${ids[4]}`, type: 'Organization' },
    })
    expect(verified.flowId).not.toBe(waiting.flowId)
    await expect(finishVerifiedInstall(config, verified, fx.memberId, verified.flowId)).resolves.toBe('expired')
    await expect(finishVerifiedInstall(config, verified, fx.ownerId, waiting.flowId)).resolves.toBe('expired')
    await expect(finishVerifiedInstall(config, verified, fx.ownerId, verified.flowId)).resolves.toBe('connected')
    expect(await rows(ids[4])).toHaveLength(1)
  })

  it('refuses a GitHub user who cannot access the candidate at the verification step', async () => {
    const { calls } = fakeGithub({ userInstallations: [ids[2]] })
    const waiting = { ...pending(fx.ownerId, ids[1]), stage: 'unconfirmed' as const, flowId: 'flow' }
    const checking = confirmPendingInstall(waiting, fx.ownerId, 'flow') as InstallState
    await expect(
      completeInstall(config, checking, fx.ownerId, { code: 'good-code', state: checking.nonce }, REDIRECT)
    ).resolves.toBe('denied')
    // The account behind the browser-supplied id was never read.
    expect(calls.some((call) => call.url.pathname === `/app/installations/${ids[1]}`)).toBe(false)
  })

  it('a stale confirmation tab is rejected without ending the current flow, which then completes', async () => {
    const installationId = randomInt(1e12, 2 ** 47)
    ids.push(installationId)
    fakeGithub({ userInstallations: [installationId] })
    const started = newInstallState({ userId: fx.ownerId, organizationId: fx.orgId })
    const setup = acceptSetup(started, fx.ownerId, { installation_id: String(installationId) }) as {
      state: InstallState
    }
    const firstTab = setup.state.flowId

    // Current tab: Continue, then GitHub verifies the user.
    const step = await confirmInstallStep(config, setup.state, fx.ownerId, firstTab, REDIRECT)
    expect(step.kind).toBe('oauth')
    const checking = (step as { state: InstallState }).state
    const result = await completeInstall(
      config,
      checking,
      fx.ownerId,
      { code: 'good-code', state: checking.nonce },
      REDIRECT
    )
    const verified = (result as { verified: InstallState }).verified

    // A tab still showing the first step posts its old flow id: rejected, nothing to write or clear.
    await expect(confirmInstallStep(config, verified, fx.ownerId, firstTab, REDIRECT)).resolves.toEqual({
      kind: 'stale',
    })
    await expect(confirmInstallStep(config, verified, fx.ownerId, 'made-up', REDIRECT)).resolves.toEqual({
      kind: 'stale',
    })
    await expect(confirmInstallStep(config, verified, fx.memberId, verified.flowId, REDIRECT)).resolves.toEqual({
      kind: 'missing',
    })
    expect(await rows(installationId)).toHaveLength(0)

    // The current tab's Connect still works with the unchanged flow.
    await expect(confirmInstallStep(config, verified, fx.ownerId, verified.flowId, REDIRECT)).resolves.toEqual({
      kind: 'done',
      outcome: 'connected',
    })
    expect(await rows(installationId)).toHaveLength(1)
  })

  it('does not link a verified candidate whose installation now belongs to another account', async () => {
    fakeGithub({
      userInstallations: [ids[3]],
      appInstallations: { [ids[3]]: { account: { id: 9, login: 'x', type: 'User' } } },
    })
    const verified: InstallState = {
      ...pending(fx.ownerId, ids[3]),
      stage: 'verified',
      flowId: 'flow',
      account: { id: ids[3] + 1, login: `acct-${ids[3]}`, type: 'Organization' },
    }
    await expect(finishVerifiedInstall(config, verified, fx.ownerId, 'flow')).resolves.toBe('denied')
    expect(await rows(ids[3])).toHaveLength(0)
  })

  it('refuses an installation GitHub reported deleted before it was ever linked', async () => {
    await expect(lifecycleWebhook(lifeIds[0], 'deleted')).resolves.toBe('processed')
    fakeGithub({ userInstallations: [lifeIds[0]] })
    const state = pending(fx.ownerId, lifeIds[0])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('removed')
    expect(await rows(lifeIds[0])).toHaveLength(0)
  })

  it('refuses an installation deleted on GitHub while the flow was checking it', async () => {
    // GitHub still reads it as active; the delete webhook commits between that read and the link.
    fakeGithub({
      userInstallations: [lifeIds[1]],
      duringGithubCheck: () => lifecycleWebhook(lifeIds[1], 'deleted').then(() => undefined),
    })
    const state = pending(fx.ownerId, lifeIds[1])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('removed')
    expect(await rows(lifeIds[1])).toHaveLength(0)
  })

  it('links as suspended an installation suspended on GitHub while the flow was checking it', async () => {
    fakeGithub({
      userInstallations: [lifeIds[2]],
      duringGithubCheck: () => lifecycleWebhook(lifeIds[2], 'suspend').then(() => undefined),
    })
    const state = pending(fx.ownerId, lifeIds[2])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('connected')
    const [row] = await rows(lifeIds[2])
    expect(row.suspendedAt).toEqual(new Date('2026-12-07T10:00:00Z'))
  })

  it('links as active an installation unsuspended after GitHub read it as suspended', async () => {
    fakeGithub({
      userInstallations: [lifeIds[3]],
      appInstallations: { [lifeIds[3]]: { suspended_at: '2026-12-01T00:00:00Z' } },
      duringGithubCheck: () => lifecycleWebhook(lifeIds[3], 'unsuspend').then(() => undefined),
    })
    const state = pending(fx.ownerId, lifeIds[3])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('connected')
    expect((await rows(lifeIds[3]))[0].suspendedAt).toBeNull()
  })

  it('a relink that sees the switch to all repositories before its webhook restores lost connections', async () => {
    const installationId = randomInt(1e12, 2 ** 47)
    ids.push(installationId)
    fakeGithub({ userInstallations: [installationId] })
    const first = pending(fx.ownerId, installationId)
    await expect(
      completeInstall(config, first, fx.ownerId, { code: 'good-code', state: first.nonce }, REDIRECT)
    ).resolves.toBe('connected')
    const [linkedRow] = await rows(installationId)
    expect(linkedRow.repositorySelection).toBe('selected')
    const connectionId = randomUUID()
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId: fx.proj.id,
      installationRowId: linkedRow.id,
      repoId: installationId + 1,
      repoFullName: 'acme/lost',
      isDefault: true,
      accessLostAt: new Date(),
    })

    // On GitHub the installation now covers all repositories; the admin relinks before that webhook arrives.
    fakeGithub({
      userInstallations: [installationId],
      appInstallations: { [installationId]: { repository_selection: 'all' } },
    })
    const again = pending(fx.ownerId, installationId)
    await expect(
      completeInstall(config, again, fx.ownerId, { code: 'good-code', state: again.nonce }, REDIRECT)
    ).resolves.toBe('connected')
    const [relinked] = await rows(installationId)
    expect(relinked.repositorySelection).toBe('all')
    expect(relinked.repositoryAccessRevision).toBe(linkedRow.repositoryAccessRevision + 1)
    const connection = async () =>
      (await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId)))[0]
    expect((await connection()).accessLostAt).toBeNull()

    // The late webhook reports `all` again: nothing more changes.
    const track = (id: string) => (deliveries.push(id), id)
    await expect(
      handleWebhookDelivery({
        deliveryId: track(randomUUID()),
        event: 'installation',
        payload: {
          action: 'new_permissions_accepted',
          installation: { id: installationId, repository_selection: 'all' },
        },
      })
    ).resolves.toBe('processed')
    expect((await rows(installationId))[0].repositoryAccessRevision).toBe(relinked.repositoryAccessRevision)
    expect((await connection()).accessLostAt).toBeNull()
  })

  it('a relink keeps a newer webhook’s removal when GitHub’s answer (all repositories) is older', async () => {
    const installationId = randomInt(1e12, 2 ** 47)
    ids.push(installationId)
    fakeGithub({
      userInstallations: [installationId],
      appInstallations: { [installationId]: { repository_selection: 'all' } },
    })
    const first = pending(fx.ownerId, installationId)
    await expect(
      completeInstall(config, first, fx.ownerId, { code: 'good-code', state: first.nonce }, REDIRECT)
    ).resolves.toBe('connected')
    const [linkedRow] = await rows(installationId)
    expect(linkedRow.repositorySelection).toBe('all')
    const repoId = installationId + 1
    const connectionId = randomUUID()
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId: fx.proj.id,
      installationRowId: linkedRow.id,
      repoId,
      repoFullName: 'acme/narrowed',
      isDefault: true,
    })

    // The relink reads `all` from GitHub; before it takes the lock, a webhook narrows the installation to selected
    // repositories and removes this one.
    const deliveryId = randomUUID()
    deliveries.push(deliveryId)
    fakeGithub({
      userInstallations: [installationId],
      appInstallations: { [installationId]: { repository_selection: 'all' } },
      duringGithubCheck: () =>
        handleWebhookDelivery({
          deliveryId,
          event: 'installation_repositories',
          payload: {
            action: 'removed',
            installation: { id: installationId, repository_selection: 'selected' },
            repositories_removed: [{ id: repoId }],
          },
        }).then(() => undefined),
    })
    const again = pending(fx.ownerId, installationId)
    await expect(
      completeInstall(config, again, fx.ownerId, { code: 'good-code', state: again.nonce }, REDIRECT)
    ).resolves.toBe('connected')

    const [relinked] = await rows(installationId)
    expect(relinked.repositorySelection).toBe('selected')
    const [connection] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
    expect(connection.accessLostAt).not.toBeNull()
  })

  it('refuses an installation of another App', async () => {
    fakeGithub({ userInstallations: [ids[1]], appInstallations: { [ids[1]]: { app_id: 1 } } })
    const state = pending(fx.ownerId, ids[1])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('denied')
    expect(await rows(ids[1])).toHaveLength(0)
  })

  it('refuses a wrong state, another user, no pending install, a cancelled or bad code', async () => {
    const { calls } = fakeGithub({ userInstallations: [ids[1]] })
    const state = pending(fx.ownerId, ids[1])
    const good = { code: 'good-code', state: state.nonce }
    await expect(completeInstall(config, state, fx.ownerId, { ...good, state: 'x' }, REDIRECT)).resolves.toBe('expired')
    await expect(completeInstall(config, state, fx.memberId, good, REDIRECT)).resolves.toBe('expired')
    await expect(completeInstall(config, null, fx.ownerId, good, REDIRECT)).resolves.toBe('expired')
    await expect(completeInstall(config, state, null, good, REDIRECT)).resolves.toBe('expired')
    await expect(
      completeInstall(config, state, fx.ownerId, { state: state.nonce, error: 'access_denied' }, REDIRECT)
    ).resolves.toBe('cancelled')
    const noCandidate = pending(fx.ownerId)
    await expect(
      completeInstall(config, noCandidate, fx.ownerId, { code: 'good-code', state: noCandidate.nonce }, REDIRECT)
    ).resolves.toBe('cancelled')
    expect(calls).toHaveLength(0)
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'stolen', state: state.nonce }, REDIRECT)
    ).resolves.toBe('failed')
    expect(await rows(ids[1])).toHaveLength(0)
  })

  it('refuses a user who is no longer a workspace admin before calling GitHub', async () => {
    const { calls } = fakeGithub({ userInstallations: [ids[1]] })
    const state = pending(fx.memberId, ids[1])
    await expect(
      completeInstall(config, state, fx.memberId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('denied')
    expect(calls).toHaveLength(0)
    const foreign = pending(fx.outsiderId, ids[1], fx.orgId)
    await expect(
      completeInstall(config, foreign, fx.outsiderId, { code: 'good-code', state: foreign.nonce }, REDIRECT)
    ).resolves.toBe('denied')
  })

  it('refuses a user demoted from workspace admin while GitHub is being checked', async () => {
    const setRole = (role: string) =>
      db
        .update(member)
        .set({ role })
        .where(and(eq(member.organizationId, fx.orgId), eq(member.userId, fx.memberId)))
    await setRole('admin')
    try {
      fakeGithub({ userInstallations: [ids[5]], duringGithubCheck: () => setRole('member').then(() => undefined) })
      const state = pending(fx.memberId, ids[5])
      await expect(
        completeInstall(config, state, fx.memberId, { code: 'good-code', state: state.nonce }, REDIRECT)
      ).resolves.toBe('denied')
      expect(await rows(ids[5])).toHaveLength(0)
    } finally {
      await setRole('member')
    }
  })

  it('reports an installation of another workspace as taken, and relinking updates details', async () => {
    fakeGithub({ userInstallations: [ids[0]] })
    const other = pending(fx.outsiderId, ids[0], fx.otherOrgId)
    await expect(
      completeInstall(config, other, fx.outsiderId, { code: 'good-code', state: other.nonce }, REDIRECT)
    ).resolves.toBe('taken')
    expect((await rows(ids[0]))[0].organizationId).toBe(fx.orgId)

    fakeGithub({
      userInstallations: [ids[0]],
      appInstallations: {
        [ids[0]]: { account: { id: 5, login: 'renamed', type: 'User' }, suspended_at: '2026-12-01T00:00:00Z' },
      },
      githubUserId: 5,
    })
    const again = pending(fx.ownerId, ids[0])
    await expect(
      completeInstall(config, again, fx.ownerId, { code: 'good-code', state: again.nonce }, REDIRECT)
    ).resolves.toBe('connected')
    const [row] = await rows(ids[0])
    expect(row).toMatchObject({ accountLogin: 'renamed', accountType: 'User' })
    expect(row.suspendedAt).not.toBeNull()
    expect((await listInstallations(fx.orgId, config)).find((i) => i.installationId === ids[0])).toMatchObject({
      suspended: true,
      settingsUrl: `https://github.invalid/settings/installations/${ids[0]}`,
    })
  })

  it('reports GitHub errors as failed', async () => {
    mockGithubFetch({ 'POST /login/oauth/access_token': { status: 502 } })
    const state = pending(fx.ownerId, ids[3])
    await expect(
      completeInstall(config, state, fx.ownerId, { code: 'good-code', state: state.nonce }, REDIRECT)
    ).resolves.toBe('failed')
  })

  it('binds an install to the workspace the page names, and refuses one the caller does not administer', async () => {
    // The owner's session may be active in any workspace: only the requested one counts.
    const { state, url } = await startInstall(config, fx.ownerId, fx.orgId)
    expect(state).toMatchObject({ userId: fx.ownerId, organizationId: fx.orgId })
    expect(url).toBe(`https://github.invalid/apps/veerify-test/installations/new?state=${state.nonce}`)
    await expect(startInstall(config, fx.ownerId, fx.otherOrgId)).rejects.toMatchObject({ statusCode: 403 })
    await expect(startInstall(config, fx.memberId, fx.orgId)).rejects.toMatchObject({ statusCode: 403 })
    await expect(startInstall(config, fx.outsiderId, fx.otherOrgId)).resolves.toMatchObject({
      state: { organizationId: fx.otherOrgId },
    })
  })

  it('unlinks only an installation of the given workspace', async () => {
    const [row] = await rows(ids[0])
    await expect(unlinkInstallation(fx.otherOrgId, row.id)).rejects.toMatchObject({ statusCode: 404 })
    await unlinkInstallation(fx.orgId, row.id)
    expect(await rows(ids[0])).toHaveLength(0)
    await expect(unlinkInstallation(fx.orgId, row.id)).rejects.toMatchObject({ statusCode: 404 })
  })
})
