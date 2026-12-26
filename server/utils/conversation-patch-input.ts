/**
 * The body of a conversation change and its checks, shared by `PATCH /api/support/conversations/[id]` and
 * `POST /api/support/conversations/bulk`.
 */
import { z } from 'zod'
import { createError } from 'h3'
import { SNOOZE_MAX_MS } from '~/lib/support-snooze'
import {
  snoozeEndedError,
  type ConversationRow,
  type ConversationUpdatePatch,
} from '~/server/utils/conversation-update'
import { hasProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'

export const conversationPatchSchema = z.object({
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

export type ConversationPatchInput = z.infer<typeof conversationPatchSchema>

function invalid(message: string) {
  return createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    data: createErrorResponse(ErrorCode.VALIDATION_ERROR, message),
  })
}

/** The patch to give `updateConversation`, checked against the conversation as it was read (400 / 409). */
export async function resolveConversationPatch(
  existing: ConversationRow,
  input: ConversationPatchInput
): Promise<ConversationUpdatePatch> {
  // A foreign key proves the user and project exist, not that they belong to
  // this conversation's project - same cross-tenant gap Stage 01 closed for
  // contacts and companies.
  if (input.assigneeUserId && !(await hasProjectAccess(existing.projectId, input.assigneeUserId))) {
    throw invalid('Assignee is not a member of this project')
  }

  const { snoozedUntil, openIfPast, ...rest } = input
  const patch: ConversationUpdatePatch = { ...rest }
  if (snoozedUntil === undefined) return patch

  // A new wake time alone, on a conversation a reply or the wake job has reopened: the snooze is over (409).
  if (input.status === undefined && existing.status !== 'snoozed') throw snoozeEndedError()
  if ((input.status ?? existing.status) !== 'snoozed') throw invalid('snoozedUntil goes with status snoozed')
  const until = snoozedUntil === null ? null : new Date(snoozedUntil)
  const now = Date.now()
  const past = until !== null && until.getTime() <= now
  if (past && openIfPast && input.status === 'snoozed') {
    // Undo of a change to a snooze that ended meanwhile: open, as the wake would have left it (#241).
    patch.status = 'open'
  } else if (until && (past || until.getTime() > now + SNOOZE_MAX_MS)) {
    throw invalid('Snooze until a time in the next 365 days')
  } else {
    patch.snoozedUntil = until
  }
  return patch
}
