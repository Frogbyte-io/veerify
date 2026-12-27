import { and, desc, eq, ne, or } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { project, projectDomain } from '~/server/database/schema/feedback'
import { createLogger } from '~/server/utils/logger'
import { assertProjectDomainAvailable, STATUS_PAGE_DOMAIN } from './domain-repository'
import {
  registerProjectCustomDomain,
  removeProjectCustomDomain,
  validateProjectCustomDomain,
  verifyProjectCustomDomain,
} from './domain-service'
import type { DomainProviderResult } from './provider'

/**
 * A second domain per project that opens the public status page at its root (`status.example.com`). It is a `domain`
 * row of kind `status_page`; unlike the site's domain nothing is mirrored to `project.customDomain` or
 * `project.settings`. At most one per project is not detached (kept by the project row lock).
 */

const logger = createLogger('status-domain')

type Row = typeof projectDomain.$inferSelect

const inUse = (projectId: string) =>
  and(
    eq(projectDomain.projectId, projectId),
    eq(projectDomain.kind, STATUS_PAGE_DOMAIN),
    ne(projectDomain.status, 'detached')
  )

export async function getStatusDomain(projectId: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(projectDomain)
    .where(inUse(projectId))
    .orderBy(desc(projectDomain.updatedAt))
    .limit(1)
  return row ?? null
}

/** Hostname visitors can use now, or null. */
export async function activeStatusDomain(projectId: string): Promise<string | null> {
  const row = await getStatusDomain(projectId)
  return row?.status === 'active' ? row.hostname : null
}

export function serializeStatusDomain(row: Row | null) {
  if (!row) return null
  const payload = (row.verificationPayload ?? {}) as { resolvedTo?: string[]; message?: string | null }
  return {
    hostname: row.hostname,
    status: row.status,
    dnsRecords: row.dnsRecords ?? [],
    resolvedTo: payload.resolvedTo ?? [],
    message: row.errorMessage ?? payload.message ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
  }
}

function stateOf(result: DomainProviderResult, now: Date) {
  return {
    provider: result.provider,
    status: result.status,
    verificationPayload: {
      configuredBy: result.configuredBy,
      expected: result.expected,
      resolvedTo: result.resolvedTo,
      message: result.message,
    },
    dnsRecords: result.dnsRecords,
    lastCheckedAt: now,
    errorMessage: result.status === 'error' ? result.message : null,
    updatedAt: now,
  }
}

function conflict(message: string): never {
  throw createError({ statusCode: 409, statusMessage: message })
}

/** Removes a hostname the project no longer uses. It is detached already, so a failure only leaves it registered. */
async function releaseFromProvider(row: Row) {
  try {
    await removeProjectCustomDomain(row.hostname, { providerDomainId: row.providerDomainId })
  } catch (error) {
    logger.error('Failed to remove a status page domain from the provider', {
      hostname: row.hostname,
      error: error instanceof Error ? error.message : error,
    })
  }
}

/** Registers the domain with the provider and makes it the project's status page domain, replacing the old one. */
export async function connectStatusDomain(projectId: string, input: string): Promise<Row> {
  const hostname = validateProjectCustomDomain(input)
  const current = await getStatusDomain(projectId)
  if (current?.hostname === hostname) return current

  await assertProjectDomainAvailable(hostname, projectId, STATUS_PAGE_DOMAIN)
  const result = await registerProjectCustomDomain(hostname)
  const now = new Date()

  const { row, replaced } = await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ customDomain: project.customDomain })
      .from(project)
      .where(eq(project.id, projectId))
      .for('update')
      .limit(1)
    if (!owner) throw createError({ statusCode: 404, statusMessage: 'Project not found' })
    if (owner.customDomain === hostname) conflict("This domain already opens this project's public site")

    const replaced = await tx
      .update(projectDomain)
      .set({ status: 'detached', updatedAt: now })
      .where(and(inUse(projectId), ne(projectDomain.hostname, hostname)))
      .returning()

    const values = {
      ...stateOf(result, now),
      projectId,
      kind: STATUS_PAGE_DOMAIN,
      isPrimary: false,
      providerDomainId: result.providerDomainId ?? null,
      activatedAt: result.verified ? now : null,
    }
    // Someone may have connected the hostname since the check above: only a detached row is free to take.
    const [row] = await tx
      .insert(projectDomain)
      .values({ id: crypto.randomUUID(), hostname, createdAt: now, ...values })
      .onConflictDoUpdate({
        target: projectDomain.hostname,
        set: values,
        setWhere: or(eq(projectDomain.status, 'detached'), inUse(projectId)),
      })
      .returning()
    if (!row) conflict('This custom domain is already connected to another project')
    return { row, replaced }
  })

  for (const old of replaced) await releaseFromProvider(old)
  return row
}

/** Asks the provider for the domain's state now ("Check DNS"). */
export async function verifyStatusDomain(projectId: string): Promise<Row> {
  const current = await getStatusDomain(projectId)
  if (!current) throw createError({ statusCode: 404, statusMessage: 'This project has no status page domain' })

  const result = await verifyProjectCustomDomain(current.hostname, { providerDomainId: current.providerDomainId })
  const now = new Date()
  const [row] = await db
    .update(projectDomain)
    .set({
      ...stateOf(result, now),
      ...(result.providerDomainId ? { providerDomainId: result.providerDomainId } : {}),
      ...(result.verified && !current.activatedAt ? { activatedAt: now } : {}),
    })
    .where(and(eq(projectDomain.id, current.id), inUse(projectId)))
    .returning()
  if (!row) conflict('The status page domain changed meanwhile. Reload and try again')
  return row
}

/** Disconnects the domain; the page stays available on the project's public site. */
export async function removeStatusDomain(projectId: string): Promise<void> {
  const removed = await db
    .update(projectDomain)
    .set({ status: 'detached', updatedAt: new Date() })
    .where(inUse(projectId))
    .returning()
  for (const row of removed) await releaseFromProvider(row)
}
