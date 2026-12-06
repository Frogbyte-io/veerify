import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { product, project } from '../../server/database/schema/feedback'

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
