import { randomUUID } from 'node:crypto'
import { inArray, sql } from 'drizzle-orm'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { product, project } from '../../server/database/schema/feedback'
import { resolvePoolMax } from '../../server/database/connection-config'
import type { Tx } from '../../server/services/tasks/counter'
import { lockTaskSpaces, projectSpace, spaceLockKey } from '../../server/services/tasks/space'

/**
 * Runs `hold` in a transaction that stays open, starts `contender`, waits until Postgres shows the
 * contender blocked by that transaction, then commits and returns how the contender settled. Fails if the
 * contender finishes or is not seen waiting within 5 s. Always commits and drains both before returning.
 * Needs three pooled connections (holder, contender, poll); fails at once with fewer instead of hanging.
 */
export async function settleBlockedBehind<T>(
  hold: (tx: Tx) => Promise<void>,
  contender: () => Promise<T>,
  /** Runs in the holder's transaction once the contender is seen waiting, before it commits (lock-order tests). */
  thenInHolder?: (tx: Tx) => Promise<void>
): Promise<PromiseSettledResult<T>> {
  if (resolvePoolMax() < 3) throw new Error('settleBlockedBehind needs PG_POOL_MAX of at least 3')
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  // Set only once the contender is seen waiting: a failed wait releases the holder without running `thenInHolder`.
  let reached = false
  let holderPid!: (pid: number) => void
  const pid = new Promise<number>((resolve) => (holderPid = resolve))
  const holding = db.transaction(async (tx) => {
    const result = await tx.execute(sql`select pg_backend_pid() as pid`)
    await hold(tx)
    holderPid(Number(result.rows[0]?.pid))
    await released
    if (thenInHolder && reached) await thenInHolder(tx)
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
      if ((blocked.rows[0]?.n ?? 0) > 0) {
        reached = true
        break
      }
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

/**
 * Requests queued (not granted) on this project's task lock. The key is built like the app's
 * (`spaceLockKey`, `pg_advisory_xact_lock(hashtextextended(key, 0))`); Postgres shows a bigint advisory key as
 * its high and low 32 bits in `classid` / `objid`, with `objsubid` 1.
 */
async function projectLockWaiters(projectId: string): Promise<number> {
  const key = spaceLockKey(projectSpace(projectId))
  const result = await db.execute(sql`
    select count(*)::int as n
    from pg_locks
    where locktype = 'advisory'
      and database = (select oid from pg_database where datname = current_database())
      and not granted
      and objsubid = 1
      and classid = ((hashtextextended(${key}, 0) >> 32) & 4294967295)::oid
      and objid = (hashtextextended(${key}, 0) & 4294967295)::oid
  `)
  return Number((result.rows[0] as { n: number }).n)
}

const QUEUE_TIMEOUT_MS = 5000

/**
 * Holds the project's task lock, starts each job only once the previous one is queued behind it, then releases
 * it. Postgres grants queued advisory locks in arrival order, so the jobs run in the order given. Fails if a job
 * settles before it queues or does not queue within 5 s; the lock is always released. The holder, every queued job
 * and the waiter check each hold a pool connection at once, so a smaller pool fails up front instead of hanging.
 */
export async function raceBehindLock(
  projectId: string,
  jobs: (() => Promise<unknown>)[]
): Promise<PromiseSettledResult<unknown>[]> {
  const needed = jobs.length + 2
  if (resolvePoolMax() < needed) throw new Error(`raceBehindLock needs PG_POOL_MAX >= ${needed}`)
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let locked!: () => void
  const isLocked = new Promise<void>((resolve) => (locked = resolve))
  const holder = db.transaction(async (tx) => {
    await lockTaskSpaces(tx, [projectSpace(projectId)])
    locked()
    await released
  })
  const running: Promise<unknown>[] = []
  try {
    await Promise.race([isLocked, holder.then(() => Promise.reject(new Error('lock holder ended early')))])
    for (const [index, job] of jobs.entries()) {
      let settled = false
      const promise = job()
      promise.then(
        () => (settled = true),
        () => (settled = true)
      )
      running.push(promise)
      const deadline = Date.now() + QUEUE_TIMEOUT_MS
      while ((await projectLockWaiters(projectId)) < index + 1) {
        if (settled) throw new Error(`job ${index} settled before it queued on the project lock`)
        if (Date.now() > deadline) throw new Error(`job ${index} did not queue on the project lock within 5 s`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
  } finally {
    release()
    // Jobs already started finish before this returns or throws, so a failed race never leaks into the next test.
    await Promise.allSettled(running)
    await holder
  }
  return Promise.allSettled(running)
}
