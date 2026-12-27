import { and, eq, ne, or } from 'drizzle-orm'
import { normalizeDomainHostname, type DomainProviderResult } from './provider'
import { db } from '~/server/database/drizzle'
import { project, projectDomain } from '~/server/database/schema/feedback'

type DomainDatabase = Pick<typeof db, 'insert' | 'update'>

/** What a hostname opens: the project's public site (`project.customDomain`) or only its status page. */
export type ProjectDomainKind = 'custom_subdomain' | 'status_page'
export const SITE_DOMAIN: ProjectDomainKind = 'custom_subdomain'
export const STATUS_PAGE_DOMAIN: ProjectDomainKind = 'status_page'

/** 409 when the hostname belongs to another project, or already does the other job in this one. */
export async function assertProjectDomainAvailable(
  hostname: string,
  projectId?: string,
  kind: ProjectDomainKind = SITE_DOMAIN
) {
  const normalizedHostname = normalizeDomainHostname(hostname)
  const [existing] = await db
    .select({ projectId: projectDomain.projectId, kind: projectDomain.kind, status: projectDomain.status })
    .from(projectDomain)
    .where(
      and(
        eq(projectDomain.hostname, normalizedHostname),
        or(ne(projectDomain.status, 'detached'), eq(projectDomain.projectId, projectId || ''))
      )
    )
    .limit(1)

  if (existing && existing.projectId !== projectId) {
    throw createError({ statusCode: 409, statusMessage: 'This custom domain is already connected to another project' })
  }

  if (existing && existing.status !== 'detached' && existing.kind !== kind) {
    throw createError({
      statusCode: 409,
      statusMessage:
        kind === STATUS_PAGE_DOMAIN
          ? "This domain already opens this project's public site"
          : "This domain already opens this project's status page. Remove it in Status settings first",
    })
  }

  const [legacyProject] = await db
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.customDomain, normalizedHostname), projectId ? ne(project.id, projectId) : undefined))
    .limit(1)

  if (legacyProject) {
    throw createError({ statusCode: 409, statusMessage: 'This custom domain is already connected to another project' })
  }
}

export async function getStoredProviderDomain(hostname: string, database: Pick<typeof db, 'select'> = db) {
  const [row] = await database
    .select({
      provider: projectDomain.provider,
      providerDomainId: projectDomain.providerDomainId,
      status: projectDomain.status,
    })
    .from(projectDomain)
    .where(eq(projectDomain.hostname, normalizeDomainHostname(hostname)))
    .limit(1)
  return row || null
}

export async function persistProjectDomainResult(
  projectId: string,
  result: DomainProviderResult,
  database: DomainDatabase = db
) {
  const now = new Date()
  const hostname = normalizeDomainHostname(result.hostname)
  // Only write the provider id when the provider reported one, so providers
  // that have no ids never clobber a stored value.
  const providerIdValue = result.providerDomainId ? { providerDomainId: result.providerDomainId } : {}

  await database
    .update(projectDomain)
    .set({ isPrimary: false, updatedAt: now })
    .where(and(eq(projectDomain.projectId, projectId), ne(projectDomain.hostname, hostname)))

  await database
    .insert(projectDomain)
    .values({
      id: crypto.randomUUID(),
      projectId,
      hostname,
      kind: SITE_DOMAIN,
      provider: result.provider,
      ...providerIdValue,
      status: result.status,
      isPrimary: true,
      verificationPayload: {
        configuredBy: result.configuredBy,
        expected: result.expected,
        resolvedTo: result.resolvedTo,
      },
      dnsRecords: result.dnsRecords,
      lastCheckedAt: now,
      activatedAt: result.verified ? now : null,
      errorMessage: result.status === 'error' ? result.message : null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectDomain.hostname,
      set: {
        projectId,
        // A detached status page domain may come back as the site's domain
        kind: SITE_DOMAIN,
        provider: result.provider,
        ...providerIdValue,
        status: result.status,
        isPrimary: true,
        verificationPayload: {
          configuredBy: result.configuredBy,
          expected: result.expected,
          resolvedTo: result.resolvedTo,
        },
        dnsRecords: result.dnsRecords,
        lastCheckedAt: now,
        activatedAt: result.verified ? now : null,
        errorMessage: result.status === 'error' ? result.message : null,
        updatedAt: now,
      },
    })
}

export async function detachProjectDomain(projectId: string, hostname: string, database: DomainDatabase = db) {
  await database
    .update(projectDomain)
    .set({ status: 'detached', isPrimary: false, updatedAt: new Date() })
    .where(and(eq(projectDomain.projectId, projectId), eq(projectDomain.hostname, normalizeDomainHostname(hostname))))
}
