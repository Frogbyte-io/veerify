import { randomInt, randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import {
  githubInstallation,
  githubInstallationState,
  githubRepoConnection,
  githubWebhookDelivery,
} from '../../server/database/schema/github'
import { handleWebhookDelivery } from '../../server/services/github/webhooks'
import { taskFixture } from './task-fixtures'

describe('GitHub App webhook deliveries (real Postgres)', () => {
  const fx = taskFixture('gh_webhook')
  const linked = randomInt(1e12, 2 ** 47)
  const unlinked = linked + 1
  const deliveries: string[] = []

  function deliver(event: string, payload: Record<string, any>, deliveryId = randomUUID()) {
    deliveries.push(deliveryId)
    return handleWebhookDelivery({ deliveryId, event, payload })
  }

  async function row() {
    const [found] = await db.select().from(githubInstallation).where(eq(githubInstallation.installationId, linked))
    return found
  }

  beforeAll(async () => {
    await fx.setup()
    await db.insert(githubInstallation).values({
      id: randomUUID(),
      organizationId: fx.orgId,
      installationId: linked,
      accountId: 1,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'all',
    })
  })

  afterAll(async () => {
    await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveries))
    await db.delete(githubInstallationState).where(inArray(githubInstallationState.installationId, [linked, unlinked]))
    await fx.teardown()
  })

  it('suspends and unsuspends a linked installation, and follows an account rename', async () => {
    await expect(
      deliver('installation', {
        action: 'suspend',
        installation: { id: linked, suspended_at: '2026-12-07T10:00:00Z', account: { id: 1, login: 'acme-inc' } },
      })
    ).resolves.toBe('processed')
    expect(await row()).toMatchObject({ accountLogin: 'acme-inc', suspendedAt: new Date('2026-12-07T10:00:00Z') })

    await deliver('installation', { action: 'unsuspend', installation: { id: linked } })
    expect((await row()).suspendedAt).toBeNull()
  })

  it('refreshes the repository selection on installation_repositories', async () => {
    await deliver('installation_repositories', {
      action: 'added',
      installation: { id: linked, repository_selection: 'selected' },
      repositories_added: [{ id: 5, full_name: 'acme/web' }],
    })
    expect((await row()).repositorySelection).toBe('selected')
  })

  it('marks connections whose repository was removed from the installation, and clears it when added back', async () => {
    const installationRow = (await row()).id
    const repos = { kept: linked + 100, removed: linked + 101 }
    await db.insert(githubRepoConnection).values(
      Object.values(repos).map((repoId) => ({
        id: randomUUID(),
        projectId: fx.proj.id,
        installationRowId: installationRow,
        repoId,
        repoFullName: `acme/${repoId}`,
        isDefault: true,
      }))
    )
    const lost = async () =>
      Object.fromEntries(
        (
          await db
            .select()
            .from(githubRepoConnection)
            .where(eq(githubRepoConnection.installationRowId, installationRow))
        ).map((item) => [item.repoId, Boolean(item.accessLostAt)])
      )

    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: linked, repository_selection: 'selected' },
      repositories_removed: [{ id: repos.removed, full_name: 'acme/removed' }],
    })
    expect(await lost()).toEqual({ [repos.kept]: false, [repos.removed]: true })

    await deliver('installation_repositories', {
      action: 'added',
      installation: { id: linked, repository_selection: 'selected' },
      repositories_added: [{ id: repos.removed, full_name: 'acme/removed' }],
    })
    expect(await lost()).toEqual({ [repos.kept]: false, [repos.removed]: false })

    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: linked, repository_selection: 'selected' },
      repositories_removed: [{ id: repos.kept }, { id: repos.removed }],
    })
    expect(await lost()).toEqual({ [repos.kept]: true, [repos.removed]: true })
    // Deliveries that keep reporting `selected` change nothing on their own.
    await deliver('installation', {
      action: 'new_permissions_accepted',
      installation: { id: linked, repository_selection: 'selected' },
    })
    expect(await lost()).toEqual({ [repos.kept]: true, [repos.removed]: true })
    // Switching the installation to all repositories gives access back to every connection, once.
    await deliver('installation', {
      action: 'new_permissions_accepted',
      installation: { id: linked, repository_selection: 'all' },
    })
    expect(await lost()).toEqual({ [repos.kept]: false, [repos.removed]: false })

    // Still `all`: a later removal is kept, and another delivery reporting `all` does not restore it.
    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: linked, repository_selection: 'all' },
      repositories_removed: [{ id: repos.removed }],
    })
    expect(await lost()).toEqual({ [repos.kept]: false, [repos.removed]: true })
    await deliver('installation_repositories', {
      action: 'removed',
      installation: { id: linked, repository_selection: 'all' },
      repositories_removed: [{ id: repos.kept }],
    })
    expect(await lost()).toEqual({ [repos.kept]: true, [repos.removed]: true })
  })

  it('applies a delivery once: a redelivery is a duplicate', async () => {
    const id = randomUUID()
    await expect(deliver('installation', { action: 'suspend', installation: { id: linked } }, id)).resolves.toBe(
      'processed'
    )
    await db.update(githubInstallation).set({ suspendedAt: null }).where(eq(githubInstallation.installationId, linked))
    await expect(deliver('installation', { action: 'suspend', installation: { id: linked } }, id)).resolves.toBe(
      'duplicate'
    )
    expect((await row()).suspendedAt).toBeNull()

    const copies = await Promise.all([1, 2, 3].map(() => deliver('ping', { zen: 'Keep it simple' }, `${id}-ping`)))
    expect(copies.filter((result) => result === 'processed')).toHaveLength(1)
  })

  it('leaves no delivery row when applying it fails, so a redelivery is applied', async () => {
    const id = randomUUID()
    // The real transaction runs (delivery row and effect), then fails before it commits.
    const transaction = db.transaction.bind(db)
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce((async (run: any) =>
      transaction(async (tx) => {
        await run(tx)
        throw new Error('connection lost')
      })) as any)
    try {
      await expect(deliver('installation', { action: 'suspend', installation: { id: linked } }, id)).rejects.toThrow(
        'connection lost'
      )
    } finally {
      spy.mockRestore()
    }
    expect(await db.select().from(githubWebhookDelivery).where(eq(githubWebhookDelivery.deliveryId, id))).toHaveLength(
      0
    )
    expect((await row()).suspendedAt).toBeNull()
    await expect(deliver('installation', { action: 'suspend', installation: { id: linked } }, id)).resolves.toBe(
      'processed'
    )
    expect((await row()).suspendedAt).not.toBeNull()
  })

  it('never links an installation from a webhook', async () => {
    await expect(
      deliver('installation', {
        action: 'created',
        installation: { id: unlinked, account: { id: 2, login: 'evil', type: 'User' } },
      })
    ).resolves.toBe('processed')
    expect(
      await db.select().from(githubInstallation).where(eq(githubInstallation.installationId, unlinked))
    ).toHaveLength(0)
  })

  it('remembers lifecycle events of installations no workspace has linked yet', async () => {
    const state = async () =>
      (await db.select().from(githubInstallationState).where(eq(githubInstallationState.installationId, unlinked)))[0]
    await deliver('installation', {
      action: 'suspend',
      installation: { id: unlinked, suspended_at: '2026-12-07T09:00:00Z' },
    })
    expect(await state()).toMatchObject({ deletedAt: null, suspendedAt: new Date('2026-12-07T09:00:00Z') })
    await deliver('installation', { action: 'unsuspend', installation: { id: unlinked } })
    expect((await state()).suspendedAt).toBeNull()
    await deliver('installation', { action: 'deleted', installation: { id: unlinked } })
    expect((await state()).deletedAt).not.toBeNull()
    expect(
      await db.select().from(githubInstallation).where(eq(githubInstallation.installationId, unlinked))
    ).toHaveLength(0)
  })

  it('acknowledges issue events without storing them', async () => {
    const id = randomUUID()
    await expect(deliver('issues', { action: 'opened', installation: { id: linked } }, id)).resolves.toBe('ignored')
    expect(await db.select().from(githubWebhookDelivery).where(eq(githubWebhookDelivery.deliveryId, id))).toHaveLength(
      0
    )
  })

  it('removes the installation when it is uninstalled on GitHub', async () => {
    await deliver('installation', { action: 'deleted', installation: { id: linked } })
    expect(await row()).toBeUndefined()
  })
})
