import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { statusCheckHourly, statusIncident, statusMonitor } from '../../server/database/schema/status'
import {
  buildPublicStatusPage,
  clearPublicStatusCache,
  hasPublicStatusPage,
  loadPublicStatusPage,
} from '../../server/services/status/public-page'
import { resolvePublicFields } from '../../server/utils/status-monitor-input'

const key = randomUUID().slice(0, 8)
const ids = { org: `pubstatus_org_${key}`, project: `pubstatus_proj_${key}` }
const MINUTE = 60_000
const DAY = 86_400_000
const now = new Date()
const on = { id: ids.project, settings: { statusEnabled: true } }

beforeAll(async () => {
  await db.insert(organization).values({ id: ids.org, name: 'Public Status', slug: `pubstatus-${key}` })
  await db.insert(project).values({
    id: ids.project,
    organizationId: ids.org,
    slug: 'site',
    name: 'Site',
    isPublic: true,
    settings: { statusEnabled: true },
  })
})

afterAll(async () => {
  await db.delete(project).where(eq(project.id, ids.project))
  await db.delete(organization).where(eq(organization.id, ids.org))
})

beforeEach(async () => {
  await db.delete(statusMonitor).where(eq(statusMonitor.projectId, ids.project))
  clearPublicStatusCache()
})

async function monitor(values: Partial<typeof statusMonitor.$inferInsert> = {}) {
  const id = randomUUID()
  await db.insert(statusMonitor).values({
    id,
    projectId: ids.project,
    name: 'internal-db-01',
    type: 'http',
    config: { url: 'https://secret-host.example/health?token=abc' },
    status: 'up',
    nextCheckAt: new Date(now.getTime() + MINUTE),
    publicVisible: true,
    publicName: 'API',
    ...values,
  })
  return id
}

async function incident(monitorId: string, values: Partial<typeof statusIncident.$inferInsert> = {}) {
  await db.insert(statusIncident).values({
    id: randomUUID(),
    projectId: ids.project,
    monitorId,
    startedAt: new Date(now.getTime() - 30 * MINUTE),
    cause: 'connect ECONNREFUSED 10.0.0.5:5432',
    ...values,
  })
}

describe('public status page (real Postgres)', () => {
  it('lists only published monitors and leaks nothing internal', async () => {
    const api = await monitor({ status: 'down', lastResult: { ok: false, message: 'secret failure', latencyMs: 1 } })
    await incident(api)
    const hidden = await monitor({ publicVisible: false, publicName: 'Draft name' })
    await incident(hidden)

    const page = (await buildPublicStatusPage(ids.project, now))!
    expect(page.overall).toBe('major_outage')
    expect(page.components.map((c) => c.name)).toEqual(['API'])
    expect(page.incidents).toEqual([
      expect.objectContaining({ componentName: 'API', state: 'ongoing', endedAt: null, durationMinutes: 30 }),
    ])
    const json = JSON.stringify(page)
    for (const secret of ['internal-db-01', 'secret', 'ECONNREFUSED', '10.0.0.5', 'Draft name', 'http']) {
      expect(json, secret).not.toContain(secret)
    }
  })

  it('gives each component 90 days of uptime, oldest first', async () => {
    const id = await monitor()
    const hour = (daysAgo: number) => {
      const date = new Date(now.getTime() - daysAgo * DAY)
      date.setUTCMinutes(0, 0, 0)
      return date
    }
    await db.insert(statusCheckHourly).values([
      { monitorId: id, hour: hour(0), checks: 60, failures: 0 },
      { monitorId: id, hour: hour(3), checks: 40, failures: 10 },
    ])
    const [component] = (await buildPublicStatusPage(ids.project, now))!.components
    expect(component!.days).toHaveLength(90)
    expect(component!.days.at(-1)).toEqual({ date: now.toISOString().slice(0, 10), uptime: 100 })
    expect(component!.days.at(-4)!.uptime).toBe(75)
    expect(component!.days[0]!.uptime).toBeNull()
    expect(component!.uptime90d).toBe(90)
  })

  it('does not vouch for a monitor whose checks have stopped', async () => {
    await monitor({ nextCheckAt: new Date(now.getTime() - 20 * MINUTE) })
    expect((await buildPublicStatusPage(ids.project, now))!.components[0]!.state).toBe('unknown')
  })

  it('says a paused outage ended with the pause, not with a recovery', async () => {
    const id = await monitor({ paused: true, status: 'paused' })
    const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * MINUTE)
    await incident(id, { startedAt: at(90), resolvedAt: at(60), resolution: 'recovered' })
    await incident(id, { startedAt: at(30), resolvedAt: at(10), resolution: 'paused' })
    const page = (await buildPublicStatusPage(ids.project, now))!
    expect(page.overall).toBe('paused')
    expect(page.incidents.map((i) => i.state)).toEqual(['monitoring_paused', 'resolved'])
  })

  it('exists only while Status is on and something is published', async () => {
    expect(await hasPublicStatusPage(on)).toBe(false)
    expect(await loadPublicStatusPage(on)).toBeNull()
    const id = await monitor()
    // The empty answer above is cached until a monitor changes through the API, which clears it
    clearPublicStatusCache(ids.project)
    expect(await hasPublicStatusPage(on)).toBe(true)
    expect((await loadPublicStatusPage(on))!.components).toHaveLength(1)

    const off = { id: ids.project, settings: { statusEnabled: false } }
    expect(await hasPublicStatusPage(off)).toBe(false)
    expect(await loadPublicStatusPage(off)).toBeNull()

    await db.update(statusMonitor).set({ publicVisible: false }).where(eq(statusMonitor.id, id))
    clearPublicStatusCache(ids.project)
    expect(await loadPublicStatusPage(on)).toBeNull()
  })

  it('refuses to publish a monitor without a public name', async () => {
    expect(() => resolvePublicFields({ publicVisible: true })).toThrow()
    expect(() => resolvePublicFields({ publicName: null }, { publicVisible: true, publicName: 'API' })).toThrow()
    expect(resolvePublicFields({ publicVisible: true }, { publicVisible: false, publicName: 'API' })).toEqual({
      publicVisible: true,
      publicName: 'API',
    })
    // The database holds the same rule
    await expect(monitor({ publicName: null })).rejects.toThrow()
  })
})
