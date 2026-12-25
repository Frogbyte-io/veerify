/**
 * @openapi
 * /api/support/conversations/{id}:
 *   patch:
 *     tags: [Support]
 *     summary: Update a conversation's status, priority, assignee, subject, type, or folder
 *     description: >
 *       Every status, priority, assignee, and folder change also writes an
 *       `activity` message into the thread, in the same transaction as the
 *       update. Subject changes deliberately do not - they are not an
 *       operational event worth an inline feed entry.
 *
 *       Archive is `status: closed` (labelled Archived in the UI). Spam and
 *       Trash are folders, not statuses: `spam: true` sets `spamAt`, `spam: false`
 *       clears it; `deleted: true` sets `deletedAt` (the conversation is purged
 *       permanently after 30 days), `deleted: false` restores it. A conversation
 *       keeps its status while in a folder, and re-sending the current state is
 *       a no-op.
 *
 *       `behaviour` switches the conversation between plain mail (`mail`) and a
 *       support case (`helpdesk`; SLA, auto-replies, CSAT and automation rules
 *       apply). A real change writes an `activity` message ("Turned this into
 *       a support case." / "Turned this into plain mail."). Becoming a support
 *       case assigns the SLA policy that applies now; becoming plain mail clears
 *       `slaPolicyId`, the three due dates and `slaPausedAt`. The case number
 *       (`displayId`) never changes. Permissions are the same as for status changes: any member of
 *       the conversation's inbox who can work conversations (agent, supervisor,
 *       admin) or a project admin.
 *     operationId: updateSupportConversation
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               status: { type: string, enum: [open, pending, resolved, snoozed, closed] }
 *               snoozedUntil: { type: string, format: date-time, nullable: true, description: "With status snoozed: when it reopens by itself (within 365 days); null keeps it snoozed until the customer replies. Sent without status, it changes only the wake time of a conversation that is still snoozed (409 otherwise). Any other status clears it. A customer reply always reopens it." }
 *               openIfPast: { type: boolean, description: "With status snoozed and a snoozedUntil: when that time has already passed (by the server's clock), open the conversation instead of answering 400. For undoing a change to a snoozed conversation." }
 *               priority: { type: string, enum: [low, normal, high, urgent], nullable: true }
 *               assigneeUserId: { type: string, nullable: true }
 *               subject: { type: string, maxLength: 500, nullable: true }
 *               behaviour: { type: string, enum: [mail, helpdesk], description: Turn the conversation into plain mail or a support case }
 *               spam: { type: boolean, description: Move to Spam (true) or back out of it (false) }
 *               deleted: { type: boolean, description: Move to Trash (true) or restore (false) }
 *     responses:
 *       200: { description: "Conversation updated: `{ conversation, changed, previous }`; `previous` is the status and snoozedUntil this change replaced" }
 *       400: { description: "assigneeUserId does not belong to this project; snoozedUntil with a status other than snoozed, or not within the next 365 days" }
 *       403: { description: Not a member of this inbox or a project admin }
 *       404: { description: Conversation not found }
 *       409: { description: snoozedUntil without status on a conversation that is no longer snoozed }
 */
import { z } from 'zod'
import { createError } from 'h3'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireConversationAccess } from '~/server/utils/support-access'
import { snoozeEndedError, updateConversation } from '~/server/utils/conversation-update'
import { SNOOZE_MAX_MS } from '~/lib/support-snooze'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  status: z.enum(['open', 'pending', 'resolved', 'snoozed', 'closed']).optional(),
  // When a snoozed conversation comes back by itself (#39); null: when the customer replies.
  snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  openIfPast: z.boolean().optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).nullable().optional(),
  assigneeUserId: z.string().nullable().optional(),
  subject: z.string().trim().max(500).nullable().optional(),
  behaviour: z.enum(['mail', 'helpdesk']).optional(),
  spam: z.boolean().optional(),
  deleted: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const conversationId = getRouterParam(event, 'id') as string
  const body = await validateBody(event, bodySchema)

  const existing = await requireConversationAccess(conversationId, session.user.id)

  // A foreign key proves the user and project exist, not that they belong to
  // this conversation's project - same cross-tenant gap Stage 01 closed for
  // contacts and companies.
  if (body.assigneeUserId) {
    if (!(await hasProjectAccess(existing.projectId, body.assigneeUserId))) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Assignee is not a member of this project'),
      })
    }
  }

  const { snoozedUntil, openIfPast, ...rest } = body
  const patch: Parameters<typeof updateConversation>[0]['patch'] = { ...rest }
  if (snoozedUntil !== undefined) {
    // A new wake time alone, on a conversation a reply or the wake job has reopened: the snooze is over (409).
    if (body.status === undefined && existing.status !== 'snoozed') throw snoozeEndedError()
    if ((body.status ?? existing.status) !== 'snoozed') {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'snoozedUntil goes with status snoozed'),
      })
    }
    const until = snoozedUntil === null ? null : new Date(snoozedUntil)
    const now = Date.now()
    const past = until !== null && until.getTime() <= now
    if (past && openIfPast && body.status === 'snoozed') {
      // Undo of a change to a snooze that ended meanwhile: open, as the wake would have left it (#241).
      patch.status = 'open'
    } else if (until && (past || until.getTime() > now + SNOOZE_MAX_MS)) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Snooze until a time in the next 365 days'),
      })
    } else {
      patch.snoozedUntil = until
    }
  }

  const result = await updateConversation({ existing, patch, actor: session.user })
  return createSuccessResponse(result)
})
