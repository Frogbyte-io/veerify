import { randomUUID } from 'node:crypto'
import { inArray, sql } from 'drizzle-orm'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { product, project } from '../../server/database/schema/feedback'
import { resolvePoolMax } from '../../server/database/connection-config'
import type { Tx } from '../../server/services/tasks/counter'

/**
 * Runs `hold` in a transaction that stays open, starts `contender`, waits until Postgres shows the
 * contender blocked by that transaction, then commits and returns how the contender settled. Fails if the
 * contender finishes or is not seen waiting within 5 s. Always commits and drains both before returning.
 * Needs three pooled connections (holder, contender, poll); fails at once with fewer instead of hanging.
 */
export async function settleBlockedBehind<T>(
  hold: (tx: Tx) => Promise<void>,
  contender: () => Promise<T>
): Promise<PromiseSettledResult<T>> {
  if (resolvePoolMax() < 3) throw new Error('settleBlockedBehind needs PG_POOL_MAX of at least 3')
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let holderPid!: (pid: number) => void
  const pid = new Promise<number>((resolve) => (holderPid = resolve))
  const holding = db.transaction(async (tx) => {
    const result = await tx.execute(sql`select pg_backend_pid() as pid`)
    await hold(tx)
    holderPid(Number(result.rows[0]?.pid))
    await released
  })
  // A failure before the pid is known must end the wait below instead of hanging it.
  const holderReady = Promise.race([pid, holding.then(() => Promise.reject(new Error('hold ended early')))])
  let contending: Promise<PromiseSettledResult<T>> | undefined
  try {
    const holder = await holderReady
    let finished = false
    contending = Promise.allSettled([contender()]).then(([settled]) => {
      finished = true
      return settled!
    })
    const deadline = Date.now() + 5000
    for (;;) {
      if (finished) throw new Error('the contender finished without waiting for the open transaction')
      const blocked = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where ${holder} = any(pg_blocking_pids(pid))`
      )
      if ((blocked.rows[0]?.n ?? 0) > 0) break
      if (Date.now() > deadline) throw new Error('the contender was never seen waiting for the open transaction')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  } finally {
    release()
    await Promise.allSettled([holding, contending])
  }
  await holding
  return contending!
}

/**
 * An organization with an owner and a member, a second organization with an outsider, and two projects
 * with Tasks on (`proj` named Veerify → key VEER, `other` in the same org). Shared by the Stage 02 suites.
 */
export function taskFixture(name: string) {
  const suffix = randomUUID()
  const ids = {
    orgId: `${name}_org_${suffix}`,
    otherOrgId: `${name}_other_org_${suffix}`,
    ownerId: `${name}_owner_${suffix}`,
    memberId: `${name}_member_${suffix}`,
    outsiderId: `${name}_outsider_${suffix}`,
  }
  const proj = { id: `${name}_project_${suffix}`, organizationId: ids.orgId, name: 'Veerify' }
  const other = { id: `${name}_project2_${suffix}`, organizationId: ids.orgId, name: 'Other' }
  const productIds = { proj: `${name}_product_${suffix}`, other: `${name}_product2_${suffix}` }

  async function setup() {
    await db.insert(organization).values([
      { id: ids.orgId, name: `${name} org`, slug: `${name}-${suffix}` },
      { id: ids.otherOrgId, name: `${name} other org`, slug: `${name}-other-${suffix}` },
    ])
    await db
      .insert(user)
      .values([ids.ownerId, ids.memberId, ids.outsiderId].map((id) => ({ id, name: id, email: `${id}@example.com` })))
    await db.insert(member).values([
      { id: randomUUID(), organizationId: ids.orgId, userId: ids.ownerId, role: 'owner' },
      { id: randomUUID(), organizationId: ids.orgId, userId: ids.memberId, role: 'member' },
      { id: randomUUID(), organizationId: ids.otherOrgId, userId: ids.outsiderId, role: 'owner' },
    ])
    await db.insert(project).values([
      { ...proj, slug: `${name}-p-${suffix}`, settings: { tasksEnabled: true } },
      { ...other, slug: `${name}-p2-${suffix}`, settings: { tasksEnabled: true } },
    ])
    await db.insert(product).values([
      { id: productIds.proj, projectId: proj.id, name: 'Main', slug: 'main' },
      { id: productIds.other, projectId: other.id, name: 'Main', slug: 'main' },
    ])
  }

  async function teardown() {
    await db.delete(organization).where(inArray(organization.id, [ids.orgId, ids.otherOrgId]))
    await db.delete(user).where(inArray(user.id, [ids.ownerId, ids.memberId, ids.outsiderId]))
  }

  return { ...ids, proj, other, productIds, setup, teardown }
}
