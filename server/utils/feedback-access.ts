/**
 * Visibility scope for feedback listings that accept caller-supplied project ids
 * (`GET /api/feedback`, `GET /api/feedback/export`).
 *
 * - Project members (see `hasProjectAccess`) see every item of the project,
 *   including hidden ones and private products.
 * - Everybody else (anonymous callers, or signed-in users who are not members)
 *   only sees non-hidden items, in statuses the project shows, of PUBLIC products of PUBLIC projects.
 * - A project that is neither accessible nor public is a 403 (404 when it does not exist),
 *   so callers can never read feedback by guessing ids.
 */
import { and, eq, inArray, or, type SQL } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { feedback, product, project } from '~/server/database/schema/feedback'
import { createErrorResponse, ErrorCode } from './response'
import { requirePublicProject, resolveProjectRole } from './project-access'
import { isPublicFeedbackStatus, publicFeedbackCondition } from './feedback-public-status'
import { isModuleEnabled } from '~/lib/modules'

export interface FeedbackListScope {
  /** SQL condition restricting `feedback` rows to what the caller may see */
  condition: SQL
  /** Projects the caller is a member of (full visibility) */
  memberProjectIds: Set<string>
}

function fail(statusCode: 403 | 404, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 403 ? 'Forbidden' : 'Not Found',
    data: createErrorResponse(statusCode === 403 ? ErrorCode.FORBIDDEN : ErrorCode.NOT_FOUND, message),
  })
}

export async function resolveFeedbackListScope(
  requestedProjectIds: string[],
  userId: string | null,
  options: { membersOnly?: boolean } = {}
): Promise<FeedbackListScope> {
  const ids = [...new Set(requestedProjectIds)]
  if (ids.length === 0) fail(404, 'Project not found')

  const projects = await db.select().from(project).where(inArray(project.id, ids))
  if (projects.length !== ids.length) fail(404, 'Project not found')

  const memberProjectIds = new Set<string>()
  const publicProjects: (typeof projects)[number][] = []
  for (const proj of projects) {
    const role = userId ? await resolveProjectRole(proj, userId) : null
    if (role) {
      requireFeedbackOn(proj, { read: true })
      memberProjectIds.add(proj.id)
    } else if (!options.membersOnly && proj.isPublic) {
      // The public board only lists while Feedback is on
      if (isModuleEnabled(proj.settings as Record<string, unknown> | null, 'feedbackEnabled')) {
        publicProjects.push(proj)
      }
    } else fail(403, 'You do not have access to this project')
  }

  const branches: SQL[] = []
  if (memberProjectIds.size > 0) branches.push(inArray(feedback.projectId, [...memberProjectIds]))

  if (publicProjects.length > 0) {
    const publicProducts = await db
      .select({ id: product.id, projectId: product.projectId })
      .from(product)
      .where(
        and(
          inArray(
            product.projectId,
            publicProjects.map((proj) => proj.id)
          ),
          eq(product.isPublic, true)
        )
      )
    for (const proj of publicProjects) {
      const productIds = publicProducts.filter((p) => p.projectId === proj.id).map((p) => p.id)
      if (productIds.length > 0) {
        branches.push(and(publicFeedbackCondition(proj), inArray(feedback.productId, productIds))!)
      }
    }
  }

  // No visible branch (e.g. only private products): match nothing.
  const condition = branches.length > 0 ? or(...branches)! : eq(feedback.id, '')
  return { condition, memberProjectIds }
}

/**
 * Feedback routes work while the project's Feedback tool is on. Reads (`read: true`) also work while only Roadmap is
 * on, because roadmap cards are feedback items. 403 `FEEDBACK_DISABLED` otherwise.
 */
export function requireFeedbackOn(proj: { settings: unknown }, options: { read?: boolean } = {}) {
  const settings = proj.settings as Record<string, unknown> | null
  if (isModuleEnabled(settings, 'feedbackEnabled')) return
  if (options.read && isModuleEnabled(settings, 'roadmapEnabled')) return
  throw createError({
    statusCode: 403,
    statusMessage: 'Forbidden',
    data: createErrorResponse('FEEDBACK_DISABLED', 'The Feedback tool is off for this project'),
  })
}

/** `requireFeedbackOn` for a project known only by id (404 when it does not exist). */
export async function requireFeedbackOnForProject(projectId: string, options: { read?: boolean } = {}) {
  const [row] = await db.select({ settings: project.settings }).from(project).where(eq(project.id, projectId)).limit(1)
  if (!row) fail(404, 'Project not found')
  requireFeedbackOn(row, options)
}

/** A project's public feedback board (listing and anonymous submissions): 404 while Feedback is off. */
export function requirePublicFeedbackBoard(proj: { settings: unknown }) {
  if (!isModuleEnabled(proj.settings as Record<string, unknown> | null, 'feedbackEnabled')) {
    fail(404, 'Feedback is not available for this project')
  }
}

/**
 * Gate for non-members reading or interacting with a single feedback item:
 * the project must be public, the item's product must be public (private
 * products answer 404 so they are not revealed), and hidden items, or items in
 * a status the project keeps private, are only visible to their author (`allowHidden`). With Feedback and Roadmap both off, items 404.
 */
export async function requirePublicFeedback(
  fb: { projectId: string; productId: string; isHidden: boolean; status: string },
  options: { allowHidden?: boolean } = {}
) {
  const proj = await requirePublicProject(fb.projectId)
  // Public items are reached from the board and from roadmap cards; with both tools off they do not exist.
  const settings = proj.settings as Record<string, unknown> | null
  if (!isModuleEnabled(settings, 'feedbackEnabled') && !isModuleEnabled(settings, 'roadmapEnabled')) {
    fail(404, 'Feedback not found')
  }
  const [prod] = await db
    .select({ isPublic: product.isPublic })
    .from(product)
    .where(and(eq(product.id, fb.productId), eq(product.projectId, fb.projectId)))
    .limit(1)
  const isHidden = fb.isHidden || !isPublicFeedbackStatus(proj, fb.status)
  if (!prod?.isPublic || (isHidden && !options.allowHidden)) fail(404, 'Feedback not found')
  return proj
}
