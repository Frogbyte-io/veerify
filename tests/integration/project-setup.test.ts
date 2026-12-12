import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { feedback, product, project } from '../../server/database/schema/feedback'
import { projectModulesFromTools } from '../../lib/modules'
import { projectSetupState } from '../../server/services/project-setup'

const key = randomUUID().slice(0, 8)
const ids = { org: `setup_org_${key}`, project: `setup_proj_${key}`, product: `setup_prod_${key}` }
const settings = projectModulesFromTools(['feedbackEnabled', 'roadmapEnabled', 'statusEnabled', 'tasksEnabled'])

beforeAll(async () => {
  await db.insert(organization).values({ id: ids.org, name: 'Setup Org', slug: `setup-org-${key}` })
  await db.insert(project).values({ id: ids.project, organizationId: ids.org, slug: 'setup', name: 'Setup', settings })
  await db.insert(product).values({ id: ids.product, projectId: ids.project, name: 'Main', slug: 'main', sortOrder: 0 })
})

afterAll(async () => {
  await db.delete(project).where(eq(project.id, ids.project))
  await db.delete(organization).where(eq(organization.id, ids.org))
})

describe('projectSetupState (real Postgres)', () => {
  it('reports only the tools that are on and have a step, done once their data exists', async () => {
    expect(await projectSetupState({ id: ids.project, settings })).toEqual({
      feedbackEnabled: false,
      statusEnabled: false,
      tasksEnabled: false,
    })

    const now = new Date()
    await db.insert(feedback).values({
      id: `setup_fb_${key}`,
      projectId: ids.project,
      productId: ids.product,
      title: 'First',
      body: 'x',
      createdAt: now,
      updatedAt: now,
    })
    expect((await projectSetupState({ id: ids.project, settings })).feedbackEnabled).toBe(true)
  })
})
