/**
 * Signup domains: a workspace claims mail domains so people who sign up with a verified address on one can join it.
 * Owners and admins manage them with a browser session or a personal API key alike; the rules are pure functions in
 * `organization-signup-domain-rules.ts`. Every call takes the workspace row `FOR UPDATE` first
 * (`lockWorkspace`), so the domain limit holds under concurrent claims.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, count, eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { organization, organizationSignupDomain, user } from '~/server/database/schema/auth'
import { createErrorResponse } from '~/server/utils/response'
import { deny, lockWorkspace, type Tx } from '~/server/services/organization-membership'
import { hasRole } from '~/server/services/organization-membership-rules'
import {
  checkClaimDomain,
  normalizeSignupDomain,
  readNotifyAdmins,
} from '~/server/services/organization-signup-domain-rules'

export type SignupDomainRecord = {
  id: string
  domain: string
  createdAt: Date
  createdBy: { id: string; name: string | null } | null
}

const NOT_A_MANAGER = {
  statusCode: 403 as const,
  code: 'FORBIDDEN',
  message: 'Only workspace owners and admins can manage signup domains.',
}

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null
  return e?.code === '23505' || e?.cause?.code === '23505'
}

/** Locks the workspace and 403s anyone but its owners and admins. */
async function lockForManager(tx: Tx, organizationId: string, actorId: string) {
  const locked = await lockWorkspace(tx, organizationId, actorId)
  if (!hasRole(locked.actor.role, 'owner') && !hasRole(locked.actor.role, 'admin')) deny(NOT_A_MANAGER)
  return locked
}

async function selectDomains(tx: Tx, organizationId: string, domainId?: string): Promise<SignupDomainRecord[]> {
  const rows = await tx
    .select({
      id: organizationSignupDomain.id,
      domain: organizationSignupDomain.domain,
      createdAt: organizationSignupDomain.createdAt,
      createdById: user.id,
      createdByName: user.name,
    })
    .from(organizationSignupDomain)
    .leftJoin(user, eq(organizationSignupDomain.createdBy, user.id))
    .where(
      and(
        eq(organizationSignupDomain.organizationId, organizationId),
        domainId ? eq(organizationSignupDomain.id, domainId) : undefined
      )
    )
    .orderBy(asc(organizationSignupDomain.createdAt), asc(organizationSignupDomain.domain))
  return rows.map((row) => ({
    id: row.id,
    domain: row.domain,
    createdAt: row.createdAt,
    createdBy: row.createdById ? { id: row.createdById, name: row.createdByName } : null,
  }))
}

export async function listSignupDomains(params: {
  organizationId: string
  actorId: string
}): Promise<{ domains: SignupDomainRecord[]; notifyAdmins: boolean }> {
  return db.transaction(async (tx) => {
    const { org } = await lockForManager(tx, params.organizationId, params.actorId)
    const [row] = await tx
      .select({ settings: organization.settings })
      .from(organization)
      .where(eq(organization.id, org.id))
    return { domains: await selectDomains(tx, org.id), notifyAdmins: readNotifyAdmins(row?.settings) }
  })
}

export async function addSignupDomain(params: {
  organizationId: string
  actor: { id: string }
  domain: string
}): Promise<SignupDomainRecord> {
  return db.transaction(async (tx) => {
    const { org, actor } = await lockForManager(tx, params.organizationId, params.actor.id)

    const domain = normalizeSignupDomain(params.domain)
    if (!domain) {
      deny({ statusCode: 400, code: 'INVALID_DOMAIN', message: 'Enter a domain such as example.com.' })
    }

    // The actor's address comes from the database, never from the request or the credential.
    const [actorUser] = await tx
      .select({ email: user.email, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, params.actor.id))
      .limit(1)
    const [existing] = await tx
      .select({ value: count() })
      .from(organizationSignupDomain)
      .where(eq(organizationSignupDomain.organizationId, org.id))

    const denial = checkClaimDomain({
      actorRole: actor.role,
      actorEmail: actorUser?.email ?? '',
      actorEmailVerified: actorUser?.emailVerified === true,
      domain,
      existingCount: Number(existing?.value ?? 0),
    })
    if (denial) deny(denial)

    const id = randomUUID()
    try {
      // The domain is unique across workspaces, so this also catches a claim by another workspace.
      await tx
        .insert(organizationSignupDomain)
        .values({ id, organizationId: org.id, domain, createdBy: params.actor.id })
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      deny({
        statusCode: 409,
        code: 'DOMAIN_ALREADY_CLAIMED',
        message: 'This domain is already claimed by a workspace.',
      })
    }

    const [record] = await selectDomains(tx, org.id, id)
    return record!
  })
}

export async function removeSignupDomain(params: {
  organizationId: string
  actorId: string
  domainId: string
}): Promise<{ id: string }> {
  return db.transaction(async (tx) => {
    const { org } = await lockForManager(tx, params.organizationId, params.actorId)
    const [removed] = await tx
      .delete(organizationSignupDomain)
      .where(and(eq(organizationSignupDomain.id, params.domainId), eq(organizationSignupDomain.organizationId, org.id)))
      .returning({ id: organizationSignupDomain.id })
    if (!removed) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse('NOT_FOUND', 'Signup domain not found in this organization'),
      })
    }
    return removed
  })
}

export async function setSignupDomainNotifyAdmins(params: {
  organizationId: string
  actorId: string
  notifyAdmins: boolean
}): Promise<{ notifyAdmins: boolean }> {
  return db.transaction(async (tx) => {
    const { org } = await lockForManager(tx, params.organizationId, params.actorId)
    // Merge in SQL so other keys in `settings` are kept.
    await tx
      .update(organization)
      .set({
        settings: sql`coalesce(${organization.settings}, '{}'::jsonb) || ${JSON.stringify({
          signupDomainNotifyAdmins: params.notifyAdmins,
        })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(organization.id, org.id))
    return { notifyAdmins: params.notifyAdmins }
  })
}
