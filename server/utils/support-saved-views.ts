/** Saved Inbox views (#43): who sees and changes them, and their filters as stored and as read. */
import { and, count, eq, inArray, or } from 'drizzle-orm'
import { createError } from 'h3'
import { z } from 'zod'
import {
  normalizeSupportFilters,
  SUPPORT_LIST_VIEWS,
  SUPPORT_VIEW_NAME_MAX,
  SUPPORT_VIEW_PRIORITIES,
  SUPPORT_VIEWS_PER_OWNER,
  type SupportSavedView,
  type SupportViewFilters,
} from '~/lib/support-saved-views'
import { db } from '~/server/database/drizzle'
import { projectMailAddress, supportSavedView, supportTag } from '~/server/database/schema/support'
import { hasProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { requireInboxAccess, type InboxAccess } from '~/server/utils/support-access'

export type SupportSavedViewRow = typeof supportSavedView.$inferSelect

export const savedViewInputSchema = z
  .object({
    name: z.string().trim().min(1).max(SUPPORT_VIEW_NAME_MAX),
    shared: z.boolean(),
    filters: z
      .object({
        view: z.enum(SUPPORT_LIST_VIEWS),
        addressId: z.string().min(1).optional(),
        tagId: z.string().min(1).optional(),
        assignee: z.string().min(1).optional(),
        priority: z.enum(SUPPORT_VIEW_PRIORITIES).optional(),
        receivedDays: z.number().int().min(1).max(365).optional(),
        csat: z.enum(['rated', 'unrated']).optional(),
      })
      .strict(),
  })
  .strict()

function fail(statusCode: 400 | 403 | 404 | 409, message: string) {
  const status = { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' }[statusCode]
  const code = {
    400: ErrorCode.VALIDATION_ERROR,
    403: ErrorCode.FORBIDDEN,
    404: ErrorCode.NOT_FOUND,
    409: ErrorCode.CONFLICT,
  }[statusCode]
  return createError({ statusCode, statusMessage: status, data: createErrorResponse(code, message) })
}

/** 400 unless the filters name an address of the inbox, a tag of its project and someone who can open the project. */
export async function assertValidFilters(
  inbox: { id: string; projectId: string },
  filters: SupportViewFilters,
  stored?: SupportViewFilters
): Promise<void> {
  const { addressId, tagId, assignee } = filters
  if (addressId) {
    const [row] = await db
      .select({ id: projectMailAddress.id })
      .from(projectMailAddress)
      .where(and(eq(projectMailAddress.id, addressId), eq(projectMailAddress.inboxId, inbox.id)))
    if (!row) throw fail(400, 'Address is not part of this inbox')
  }
  if (tagId) {
    const [row] = await db
      .select({ id: supportTag.id })
      .from(supportTag)
      .where(and(eq(supportTag.id, tagId), eq(supportTag.projectId, inbox.projectId)))
    if (!row) throw fail(400, 'Tag is not part of this project')
  }
  // Someone who has left still has conversations, so a view that already names them can be saved again.
  const named = assignee && assignee !== 'me' && assignee !== 'none' && assignee !== stored?.assignee
  if (named && !(await hasProjectAccess(inbox.projectId, assignee))) {
    throw fail(400, 'Assignee is not a member of this project')
  }
}

const isStaff = (access: InboxAccess) => access.effectiveRole !== 'agent'

/** Rows of one inbox as `userId` sees them. Tags and addresses deleted since are left out of the filters. */
export async function presentSavedViews(
  rows: SupportSavedViewRow[],
  access: InboxAccess,
  userId: string
): Promise<SupportSavedView[]> {
  const ids = (key: 'tagId' | 'addressId') => [...new Set(rows.flatMap((row) => row.filters[key] ?? []))]
  const [tagIds, addressIds] = [ids('tagId'), ids('addressId')]
  const tags = tagIds.length
    ? await db.select({ id: supportTag.id }).from(supportTag).where(inArray(supportTag.id, tagIds))
    : []
  const addresses = addressIds.length
    ? await db
        .select({ id: projectMailAddress.id })
        .from(projectMailAddress)
        .where(and(inArray(projectMailAddress.id, addressIds), eq(projectMailAddress.inboxId, access.id)))
    : []
  const existing = new Set([...tags, ...addresses].map((row) => row.id))
  const kept = (id: string | undefined) => (id && existing.has(id) ? id : undefined)
  return rows.map((row) => ({
    id: row.id,
    inboxId: row.inboxId,
    name: row.name,
    shared: row.shared,
    filters: normalizeSupportFilters({
      ...row.filters,
      tagId: kept(row.filters.tagId),
      addressId: kept(row.filters.addressId),
    }),
    isOwner: row.ownerUserId === userId,
    canEdit: row.ownerUserId === userId || (row.shared && isStaff(access)),
    updatedAt: row.updatedAt.toISOString(),
  }))
}

/** The caller's own views and the shared ones, by name. */
export async function listSavedViews(access: InboxAccess, userId: string): Promise<SupportSavedView[]> {
  const rows = await db
    .select()
    .from(supportSavedView)
    .where(
      and(
        eq(supportSavedView.inboxId, access.id),
        or(eq(supportSavedView.ownerUserId, userId), eq(supportSavedView.shared, true))
      )
    )
  const views = await presentSavedViews(rows, access, userId)
  return views.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

export async function assertRoomForView(inboxId: string, userId: string): Promise<void> {
  const [row] = await db
    .select({ n: count() })
    .from(supportSavedView)
    .where(and(eq(supportSavedView.inboxId, inboxId), eq(supportSavedView.ownerUserId, userId)))
  if ((row?.n ?? 0) >= SUPPORT_VIEWS_PER_OWNER) {
    throw fail(409, `You can keep up to ${SUPPORT_VIEWS_PER_OWNER} views in an inbox`)
  }
}

/** A view the caller may change. Someone else's private view is a 404, like one that does not exist. */
export async function requireEditableView(id: string, userId: string) {
  const [row] = await db.select().from(supportSavedView).where(eq(supportSavedView.id, id)).limit(1)
  if (!row) throw savedViewNotFound()
  const isOwner = row.ownerUserId === userId
  if (!isOwner && !row.shared) throw savedViewNotFound()
  const access = await requireInboxAccess(row.inboxId, userId)
  if (!isOwner && !isStaff(access)) throw fail(403, 'Only its owner or an inbox supervisor can change this view')
  return { row, access, isOwner }
}

export const savedViewNotFound = () => fail(404, 'View not found')
export const onlyOwnerSharesError = () => fail(403, 'Only its owner can stop sharing this view')
