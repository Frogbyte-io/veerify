import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { ensureTaskSettings, updateTaskSettings } from '../../server/services/tasks/settings'

describe('task settings (real Postgres)', () => {
  const orgId = `org_task_settings_${randomUUID()}`
  const otherOrgId = `org_task_settings_other_${randomUUID()}`
  const veerify = { id: `project_veerify_${randomUUID()}`, organizationId: orgId, name: 'Veerify' }
  const veery = { id: `project_veery_${randomUUID()}`, organizationId: orgId, name: 'Veery' }
  const racer = { id: `project_racer_${randomUUID()}`, organizationId: orgId, name: 'Racer' }
  const foreign = { id: `project_foreign_${randomUUID()}`, organizationId: otherOrgId, name: 'Foreign' }

  beforeAll(async () => {
    await db.insert(organization).values([
      { id: orgId, name: 'Task Settings Org', slug: `task-settings-${randomUUID()}` },
      { id: otherOrgId, name: 'Task Settings Other Org', slug: `task-settings-other-${randomUUID()}` },
    ])
    await db.insert(project).values(
      [veerify, veery, racer, foreign].map((p) => ({
        ...p,
        slug: `task-settings-${p.name.toLowerCase()}-${randomUUID()}`,
      }))
    )
  })

  afterAll(async () => {
    await db.delete(organization).where(inArray(organization.id, [orgId, otherOrgId]))
  })

  it('ensureTaskSettings derives VEER for "Veerify" and VEER2 for "Veery" in the same org', async () => {
    const first = await ensureTaskSettings(veerify)
    const second = await ensureTaskSettings(veery)
    expect(first.key).toBe('VEER')
    expect(first.doneRetentionDays).toBe(14)
    expect(second.key).toBe('VEER2')
  })

  it('ensureTaskSettings returns the same row when called twice concurrently', async () => {
    const [a, b] = await Promise.all([ensureTaskSettings(racer), ensureTaskSettings(racer)])
    expect(a.key).toBe('RACE')
    expect(b).toEqual(a)
  })

  it('updateTaskSettings rejects a key used by another project in the org with 409', async () => {
    await expect(updateTaskSettings(veery.id, orgId, { key: 'VEER' })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('updateTaskSettings rejects "veer-1" with 400', async () => {
    await expect(updateTaskSettings(veery.id, orgId, { key: 'veer-1' })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('updateTaskSettings allows the same key in a different org', async () => {
    await ensureTaskSettings(foreign)
    const updated = await updateTaskSettings(foreign.id, otherOrgId, { key: 'VEER', doneRetentionDays: 30 })
    expect(updated).toMatchObject({ key: 'VEER', doneRetentionDays: 30 })
  })

  it('updateTaskSettings keeps its own key', async () => {
    const updated = await updateTaskSettings(veerify.id, orgId, { key: 'VEER' })
    expect(updated.key).toBe('VEER')
  })
})
