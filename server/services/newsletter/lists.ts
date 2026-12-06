/**
 * Newsletter lists: validation, serialization and lookups shared by the admin and public routes.
 */
import { createError } from 'h3'
import { and, count, eq, inArray, or } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '~/server/database/drizzle'
import { product, project } from '~/server/database/schema/feedback'
import { newsletterList } from '~/server/database/schema/newsletter'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'
import { isModuleEnabled } from '~/lib/modules'
import { MAX_ORIGIN_LENGTH, normalizeOrigin } from '~/lib/support-forms'
import { DEFAULT_NEWSLETTER_CONSENT_TEXT, NEWSLETTER_LIMITS } from '~/lib/newsletter'

export type NewsletterListRow = typeof newsletterList.$inferSelect
export type ProjectRow = typeof project.$inferSelect

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

const listFields = {
  name: z.string().trim().min(1, 'Name is required').max(NEWSLETTER_LIMITS.nameLength),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .max(NEWSLETTER_LIMITS.slugLength)
    .regex(SLUG_PATTERN, 'Use lowercase letters, numbers and dashes'),
  description: z.string().trim().max(NEWSLETTER_LIMITS.descriptionLength).nullable(),
  consentText: z.string().trim().min(1, 'Consent text is required').max(NEWSLETTER_LIMITS.consentTextLength),
  productIds: z.array(z.string().max(64)).max(50),
  allowedOrigins: z.array(z.string().max(MAX_ORIGIN_LENGTH)).max(NEWSLETTER_LIMITS.allowedOrigins),
  browserSignupsEnabled: z.boolean(),
  showOnPublicSite: z.boolean(),
  apiConsentAllowed: z.boolean(),
}

type ListInput = {
  allowedOrigins?: string[]
  browserSignupsEnabled?: boolean
}

function refineOrigins(value: ListInput, ctx: z.RefinementCtx, current?: Pick<NewsletterListRow, 'allowedOrigins'>) {
  value.allowedOrigins?.forEach((origin, index) => {
    if (!normalizeOrigin(origin)) {
      ctx.addIssue({
        code: 'custom',
        path: ['allowedOrigins', index],
        message: `"${origin}" is not an origin like https://shop.example.com`,
      })
    }
  })
  const origins = value.allowedOrigins ?? current?.allowedOrigins ?? []
  if (value.browserSignupsEnabled && origins.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['allowedOrigins'],
      message: 'Add at least one allowed origin to accept signups from a website',
    })
  }
}

export const createListSchema = z
  .object({
    name: listFields.name,
    slug: listFields.slug.optional(),
    description: listFields.description.default(null),
    consentText: listFields.consentText.default(DEFAULT_NEWSLETTER_CONSENT_TEXT),
    productIds: listFields.productIds.default([]),
    allowedOrigins: listFields.allowedOrigins.default([]),
    browserSignupsEnabled: listFields.browserSignupsEnabled.default(false),
    showOnPublicSite: listFields.showOnPublicSite.default(false),
    apiConsentAllowed: listFields.apiConsentAllowed.default(false),
  })
  .strict()
  .superRefine((value, ctx) => refineOrigins(value, ctx))

export const updateListSchema = z
  .object({
    name: listFields.name.optional(),
    slug: listFields.slug.optional(),
    description: listFields.description.optional(),
    consentText: listFields.consentText.optional(),
    productIds: listFields.productIds.optional(),
    allowedOrigins: listFields.allowedOrigins.optional(),
    browserSignupsEnabled: listFields.browserSignupsEnabled.optional(),
    showOnPublicSite: listFields.showOnPublicSite.optional(),
    apiConsentAllowed: listFields.apiConsentAllowed.optional(),
  })
  .strict()

/** Origin rules for an update, checked against the stored list for the fields the update leaves out. */
export function validateListUpdate(value: z.infer<typeof updateListSchema>, current: NewsletterListRow) {
  const result = z
    .any()
    .superRefine((input, ctx) => refineOrigins(input, ctx, current))
    .safeParse({
      ...value,
      browserSignupsEnabled: value.browserSignupsEnabled ?? current.browserSignupsEnabled,
    })
  if (!result.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Validation failed',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Request validation failed', result.error.issues),
    })
  }
}

export function normalizeOrigins(origins: string[]): string[] {
  return [...new Set(origins.map((origin) => normalizeOrigin(origin)).filter((origin): origin is string => !!origin))]
}

/** What the admin API returns for a list, with subscriber counts when given. */
export function serializeList(
  row: NewsletterListRow,
  counts: { pending: number; confirmed: number; unsubscribed: number } = { pending: 0, confirmed: 0, unsubscribed: 0 }
) {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    publicId: row.publicId,
    consentText: row.consentText,
    consentTextVersion: row.consentTextVersion,
    productIds: row.productIds,
    allowedOrigins: row.allowedOrigins,
    browserSignupsEnabled: row.browserSignupsEnabled,
    showOnPublicSite: row.showOnPublicSite,
    apiConsentAllowed: row.apiConsentAllowed,
    counts,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listNotFound() {
  return createError({
    statusCode: 404,
    statusMessage: 'Not Found',
    data: createErrorResponse('LIST_NOT_FOUND', 'Newsletter list not found'),
  })
}

export function newsletterOff() {
  return createError({
    statusCode: 403,
    statusMessage: 'Forbidden',
    data: createErrorResponse('NEWSLETTER_DISABLED', 'The Newsletter tool is off for this project'),
  })
}

export function isNewsletterOn(projectRow: Pick<ProjectRow, 'settings'>): boolean {
  return isModuleEnabled(projectRow.settings as Record<string, unknown> | null, 'newsletterEnabled')
}

/** Admin routes work only while the tool is on, like the other tools. */
export function requireNewsletterOn(projectRow: Pick<ProjectRow, 'settings'>): void {
  if (!isNewsletterOn(projectRow)) throw newsletterOff()
}

export async function requireListInProject(projectId: string, listId: string): Promise<NewsletterListRow> {
  const [row] = await db
    .select()
    .from(newsletterList)
    .where(and(eq(newsletterList.id, listId), eq(newsletterList.projectId, projectId)))
    .limit(1)
  if (!row) throw listNotFound()
  return row
}

export async function findListByPublicId(publicId: string) {
  if (!publicId || publicId.length > 64) return null
  const [row] = await db
    .select({ list: newsletterList, project })
    .from(newsletterList)
    .innerJoin(project, eq(project.id, newsletterList.projectId))
    .where(eq(newsletterList.publicId, publicId))
    .limit(1)
  return row ?? null
}

export async function countProjectLists(projectId: string): Promise<number> {
  const [row] = await db.select({ value: count() }).from(newsletterList).where(eq(newsletterList.projectId, projectId))
  return Number(row?.value ?? 0)
}

export function rethrowListSlugConflict(error: unknown): never {
  if (isUniqueViolation(error, 'newsletter_list_project_slug_idx')) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'Another list in this project already uses that slug'),
    })
  }
  throw error
}

/**
 * Lists of a project named by `refs`, matched on `field`. `missing` holds the refs that matched nothing, so callers
 * can refuse the whole request instead of subscribing to a subset.
 */
export async function findProjectLists(
  projectId: string,
  refs: string[],
  field: 'slugOrId' | 'publicId' | 'id'
): Promise<{ lists: NewsletterListRow[]; missing: string[] }> {
  const unique = [...new Set(refs.map((ref) => ref.trim()).filter(Boolean))]
  if (!unique.length) return { lists: [], missing: [] }
  const match =
    field === 'publicId'
      ? inArray(newsletterList.publicId, unique)
      : field === 'id'
        ? inArray(newsletterList.id, unique)
        : or(inArray(newsletterList.slug, unique), inArray(newsletterList.id, unique))
  const lists = await db
    .select()
    .from(newsletterList)
    .where(and(eq(newsletterList.projectId, projectId), match))
  const found = new Set(lists.flatMap((list) => [list.id, list.slug, list.publicId]))
  return { lists, missing: unique.filter((ref) => !found.has(ref)) }
}

/** 400 unless every id is a product of the project. */
export async function requireProductsInProject(projectId: string, productIds: string[]) {
  if (!productIds.length) return
  const rows = await db
    .select({ id: product.id })
    .from(product)
    .where(and(eq(product.projectId, projectId), inArray(product.id, productIds)))
  if (rows.length !== new Set(productIds).size) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Validation failed',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'A product does not belong to this project', [
        { path: ['productIds'], message: 'Unknown product' },
      ]),
    })
  }
}
