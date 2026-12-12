import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { describeProjectTools, updateProjectTools } from '../../server/services/project-tools'

const key = randomUUID().slice(0, 8)
const ids = { org: `tools_org_${key}`, project: `tools_proj_${key}` }

beforeAll(async () => {
  await db.insert(organization).values({ id: ids.org, name: 'Tools Org', slug: `tools-org-${key}` })
  // An older project: Feedback never set (so on), plus unrelated settings that must survive
  await db.insert(project).values({
    id: ids.project,
    organizationId: ids.org,
    slug: 'tools',
    name: 'Tools',
    isPublic: false,
    settings: { themeMode: 'dark', supportEnabled: true },
  })
})

afterAll(async () => {
  await db.delete(project).where(eq(project.id, ids.project))
  await db.delete(organization).where(eq(organization.id, ids.org))
})

async function settings() {
  const [row] = await db.select().from(project).where(eq(project.id, ids.project))
  return row!
}

describe('updateProjectTools (real Postgres)', () => {
  it('switches only the named tools and keeps every other setting', async () => {
    await updateProjectTools(ids.project, { roadmapEnabled: true, supportEnabled: false })
    const row = await settings()
    expect(row.settings).toMatchObject({
      themeMode: 'dark',
      feedbackEnabled: true,
      roadmapEnabled: true,
      supportEnabled: false,
      tasksEnabled: false,
    })
    expect(row.isPublic).toBe(false)
    const described = describeProjectTools(row)
    expect(described.hasPublicSite).toBe(true)
    expect(described.tools.find((t) => t.key === 'roadmapEnabled')).toMatchObject({
      enabled: true,
      requires: ['feedbackEnabled'],
    })
  })

  it('keeps both of two changes made at the same time', async () => {
    await Promise.all([
      updateProjectTools(ids.project, { tasksEnabled: true }),
      updateProjectTools(ids.project, { statusEnabled: true }, { isPublic: true }),
    ])
    const row = await settings()
    expect(row.settings).toMatchObject({ tasksEnabled: true, statusEnabled: true, roadmapEnabled: true })
    expect(row.isPublic).toBe(true)
  })
})
