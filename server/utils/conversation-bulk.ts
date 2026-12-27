/** One change on many conversations (`POST /api/support/conversations/bulk`, #44). */
import { createError, isError } from 'h3'
import { z } from 'zod'
import { SUPPORT_BULK_LIMIT } from '~/lib/support-bulk'
import { conversationPatchSchema, resolveConversationPatch } from '~/server/utils/conversation-patch-input'
import { changeConversationTag } from '~/server/utils/conversation-tags'
import {
  notifyConversationAssigned,
  updateConversation,
  type ConversationRow,
} from '~/server/utils/conversation-update'
import { createLogger } from '~/server/utils/logger'
import { notifyUser } from '~/server/utils/notifications'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { requireConversationAccess } from '~/server/utils/support-access'

const logger = createLogger('support')

/** Conversations changed at the same time; each uses one database connection. */
const BULK_CONCURRENCY = 4

const bulkPatchSchema = conversationPatchSchema.omit({ subject: true, behaviour: true })

const hasChange = (patch: object | undefined) =>
  Object.entries(patch ?? {}).some(([key, value]) => key !== 'openIfPast' && value !== undefined)

export const bulkConversationsSchema = z
  .object({
    items: z
      .array(
        z.object({
          conversationId: z.string().min(1),
          patch: bulkPatchSchema.optional(),
          /** Undo: change the conversation only while these are still its values. */
          expect: z
            .object({
              status: z.string().optional(),
              priority: z.string().nullable().optional(),
              assigneeUserId: z.string().nullable().optional(),
              spam: z.boolean().optional(),
              deleted: z.boolean().optional(),
            })
            .optional(),
        })
      )
      .min(1)
      .max(SUPPORT_BULK_LIMIT),
    patch: bulkPatchSchema.optional(),
    addTagId: z.string().min(1).optional(),
    removeTagId: z.string().min(1).optional(),
  })
  .superRefine((body, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message })
    if (new Set(body.items.map((item) => item.conversationId)).size !== body.items.length) {
      fail('A conversation is listed twice')
    }
    const byPatch = body.patch !== undefined || body.items.some((item) => item.patch !== undefined)
    if (Number(byPatch) + Number(Boolean(body.addTagId)) + Number(Boolean(body.removeTagId)) !== 1) {
      fail('Send exactly one of patch, addTagId or removeTagId')
    } else if (byPatch && !body.items.every((item) => hasChange({ ...body.patch, ...item.patch }))) {
      fail('Every conversation needs something to change')
    } else if (!byPatch && body.items.some((item) => item.expect)) {
      fail('expect goes with patch')
    }
  })

export type BulkConversationsInput = z.infer<typeof bulkConversationsSchema>

/** What a change replaced, read under the conversation's lock: what Undo puts back. */
export interface BulkPrevious {
  status: string
  snoozedUntil: Date | null
  priority: string | null
  assigneeUserId: string | null
  spam: boolean
  deleted: boolean
}

export type BulkConversationResult =
  | { conversationId: string; ok: true; changed: boolean; previous?: BulkPrevious }
  | { conversationId: string; ok: false; error: { statusCode: number; code: string; message: string } }

type Item = BulkConversationsInput['items'][number]
type Actor = { id: string; name?: string | null }

function snapshot(row: ConversationRow): BulkPrevious {
  return {
    status: row.status,
    snoozedUntil: row.snoozedUntil,
    priority: row.priority,
    assigneeUserId: row.assigneeUserId,
    spam: Boolean(row.spamAt),
    deleted: Boolean(row.deletedAt),
  }
}

function itemError(error: unknown, conversationId: string) {
  if (isError(error) && error.statusCode < 500) {
    const body = (error.data as { error?: { code?: string; message?: string } } | undefined)?.error
    return {
      statusCode: error.statusCode,
      code: body?.code ?? ErrorCode.VALIDATION_ERROR,
      message: body?.message ?? error.statusMessage ?? 'Request failed',
    }
  }
  logger.error('Bulk conversation change failed', {
    conversationId,
    error: error instanceof Error ? error.message : String(error),
  })
  return { statusCode: 500, code: ErrorCode.INTERNAL_ERROR, message: 'Something went wrong' }
}

/**
 * Applies one change to many conversations. Each is authorized and written on its own by the services behind the
 * single-conversation routes, so activity, status events, SLAs, automation and realtime are the same. A failing one is
 * reported and the rest still run. Someone given several conversations at once gets one notification, not one each.
 */
export async function runConversationBulk(
  actor: Actor,
  input: BulkConversationsInput
): Promise<BulkConversationResult[]> {
  const assigned = new Map<string, ConversationRow[]>()

  const applyPatch = async (item: Item, existing: ConversationRow): Promise<BulkConversationResult> => {
    const patch = await resolveConversationPatch(existing, { ...input.patch, ...item.patch })
    let previous: BulkPrevious | undefined
    const { changed } = await updateConversation({
      existing,
      patch,
      actor,
      notifyAssignee: false,
      guard: async (locked) => {
        previous = snapshot(locked)
        const now = previous
        const stale = Object.entries(item.expect ?? {}).some(
          ([field, value]) => value !== undefined && now[field as keyof BulkPrevious] !== value
        )
        if (stale) {
          throw createError({
            statusCode: 409,
            statusMessage: 'Conflict',
            data: createErrorResponse(ErrorCode.CONFLICT, 'This conversation has changed since'),
          })
        }
        return true
      },
    })
    const assignee = patch.assigneeUserId
    // An Undo hands a conversation back to who had it: nothing new to tell them.
    if (changed && assignee && assignee !== actor.id && assignee !== previous?.assigneeUserId && !item.expect) {
      assigned.set(assignee, [...(assigned.get(assignee) ?? []), existing])
    }
    return { conversationId: item.conversationId, ok: true, changed, previous }
  }

  const runItem = async (item: Item): Promise<BulkConversationResult> => {
    try {
      const existing = await requireConversationAccess(item.conversationId, actor.id)
      const tagId = input.addTagId ?? input.removeTagId
      if (!tagId) return await applyPatch(item, existing)
      const { changed } = await changeConversationTag({
        existing,
        tagId,
        change: input.addTagId ? 'add' : 'remove',
        actorUserId: actor.id,
      })
      return { conversationId: item.conversationId, ok: true, changed }
    } catch (error) {
      return { conversationId: item.conversationId, ok: false, error: itemError(error, item.conversationId) }
    }
  }

  const results = new Array<BulkConversationResult>(input.items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(BULK_CONCURRENCY, input.items.length) }, async () => {
      while (next < input.items.length) {
        const index = next++
        results[index] = await runItem(input.items[index]!)
      }
    })
  )

  for (const [userId, rows] of assigned) {
    if (rows.length === 1) notifyConversationAssigned(rows[0]!, userId, actor)
    else {
      void notifyUser(userId, {
        type: 'conversation_assigned',
        title: `${rows.length} conversations were assigned to you`,
        link: '/inbox?view=assigned-to-me',
        actorUserId: actor.id,
        actorName: actor.name ?? undefined,
      })
    }
  }
  return results
}
