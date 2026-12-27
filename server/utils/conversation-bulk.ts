/** One change on many conversations (`POST /api/support/conversations/bulk`, #44). */
import { createError, isError } from 'h3'
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { SUPPORT_BULK_LIMIT } from '~/lib/support-bulk'
import { substituteCannedResponse } from '~/lib/support-canned-responses'
import { SUPPORT_MACRO_MAX_TAGS, type ResolvedSupportMacro } from '~/lib/support-macros'
import { db } from '~/server/database/drizzle'
import { contact } from '~/server/database/schema/support'
import type { AuthSession } from '~/server/utils/auth-middleware'
import { conversationPatchSchema, resolveConversationPatch } from '~/server/utils/conversation-patch-input'
import { createConversationReply, scheduleReplyRelease } from '~/server/utils/conversation-reply'
import { changeConversationTag } from '~/server/utils/conversation-tags'
import {
  notifyConversationsAssigned,
  updateConversation,
  type ConversationRow,
} from '~/server/utils/conversation-update'
import { createLogger } from '~/server/utils/logger'
import { requireProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { requireConversationAccess } from '~/server/utils/support-access'
import { assertMacroFits, loadMacro, resolveMacro, type SupportMacroRow } from '~/server/utils/support-macros'
import { undoConversationReply } from '~/server/utils/support-undo-send'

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
          /** Undo of a macro (#41): the tags it added. */
          removeTagIds: z.array(z.string().min(1)).max(SUPPORT_MACRO_MAX_TAGS).optional(),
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
    macroId: z.string().min(1).optional(),
    /** Required for a macro with a reply: email it (true) or make only its other changes (false). */
    sendReply: z.boolean().optional(),
    /** The macro's `updatedAt` as the person saw it: 409 when it was edited since. */
    macroUpdatedAt: z.string().datetime().optional(),
  })
  .superRefine((body, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message })
    if (new Set(body.items.map((item) => item.conversationId)).size !== body.items.length) {
      fail('A conversation is listed twice')
    }
    const byPatch = body.patch !== undefined || body.items.some((item) => item.patch ?? item.removeTagIds)
    if ([byPatch, body.addTagId, body.removeTagId, body.macroId].filter(Boolean).length !== 1) {
      fail('Send exactly one of patch, addTagId, removeTagId or macroId')
    } else if (!body.macroId && (body.sendReply !== undefined || body.macroUpdatedAt)) {
      fail('sendReply and macroUpdatedAt go with macroId')
    } else if (
      byPatch &&
      !body.items.every((item) => hasChange({ ...body.patch, ...item.patch }) || item.removeTagIds?.length)
    ) {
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
  | {
      conversationId: string
      ok: true
      changed: boolean
      previous?: BulkPrevious
      /** A macro's: the tags it added, or its reply (`undoMs`: how long the reply is held for Undo). */
      addedTagIds?: string[]
      messageId?: string
      undoMs?: number
    }
  | { conversationId: string; ok: false; error: { statusCode: number; code: string; message: string } }

type Item = BulkConversationsInput['items'][number]
type Actor = AuthSession['user']

/** A macro ready to run on many conversations: what it changes and, when it is to be sent, its reply. */
export interface BulkMacro {
  row: SupportMacroRow
  resolved: ResolvedSupportMacro
  reply: string | null
  holdForUndo: boolean
}

/** Load and check the macro of a bulk request before anything is changed. */
export async function prepareBulkMacro(
  input: BulkConversationsInput,
  actor: Actor,
  holdForUndo: boolean
): Promise<BulkMacro | null> {
  if (!input.macroId) return null
  const row = await loadMacro(input.macroId)
  await requireProjectAccess(row.projectId, actor.id)
  if (input.macroUpdatedAt && new Date(input.macroUpdatedAt).getTime() !== row.updatedAt.getTime()) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'This macro was just edited. Check it and run it again.'),
    })
  }
  if (row.reply && input.sendReply === undefined) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(
        ErrorCode.VALIDATION_ERROR,
        'This macro emails a reply: set sendReply to true to send it, or to false to make only its other changes'
      ),
    })
  }
  const reply = input.sendReply ? row.reply : null
  return { row, resolved: await resolveMacro(row, actor.id), reply, holdForUndo }
}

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

/** Run every item, `BULK_CONCURRENCY` at a time; results in the items' order. */
async function runLimited<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(BULK_CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await run(items[index]!)
      }
    })
  )
  return results
}

/**
 * Applies one change to many conversations. Each is authorized and written on its own by the services behind the
 * single-conversation routes, so activity, status events, SLAs, automation and realtime are the same. A failing one is
 * reported and the rest still run. Someone given several conversations at once gets one notification, not one each.
 */
export async function runConversationBulk(
  actor: Actor,
  input: BulkConversationsInput,
  macro: BulkMacro | null = null
): Promise<BulkConversationResult[]> {
  const assigned = new Map<string, ConversationRow[]>()
  const noteAssigned = (userId: string, row: ConversationRow) =>
    assigned.set(userId, [...(assigned.get(userId) ?? []), row])

  const applyMacro = async (existing: ConversationRow, { row, resolved, reply, holdForUndo }: BulkMacro) => {
    assertMacroFits(row, existing)
    const conversationId = existing.id
    if (reply) {
      const [customer] = await db
        .select({ name: contact.name })
        .from(contact)
        .where(eq(contact.id, existing.contactId))
        .limit(1)
      const sent = await createConversationReply({
        existing,
        actor,
        body: { kind: 'outgoing', body: substituteCannedResponse(reply, { contact: customer, agent: actor }) },
        holdForUndo,
        bulkMacro: resolved,
      })
      if (sent.assignedTo) noteAssigned(sent.assignedTo, existing)
      return { conversationId, ok: true as const, changed: true, messageId: sent.message.id, undoMs: sent.undoMs }
    }
    let previous: BulkPrevious | undefined
    const result = await updateConversation({
      existing,
      patch: { ...resolved.patch },
      tags: { add: resolved.addTagIds },
      macro: resolved,
      actor,
      notifyAssignee: false,
      guard: async (locked) => {
        assertMacroFits(row, locked)
        previous = snapshot(locked)
        return true
      },
    })
    if (result.assignedTo) noteAssigned(result.assignedTo, existing)
    const { changed, addedTagIds } = result
    return { conversationId, ok: true as const, changed, previous, addedTagIds }
  }

  const applyPatch = async (item: Item, existing: ConversationRow): Promise<BulkConversationResult> => {
    const patch = await resolveConversationPatch(existing, { ...input.patch, ...item.patch })
    let previous: BulkPrevious | undefined
    const { changed } = await updateConversation({
      existing,
      patch,
      tags: { remove: item.removeTagIds },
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
      noteAssigned(assignee, existing)
    }
    return { conversationId: item.conversationId, ok: true, changed, previous }
  }

  const runItem = async (item: Item): Promise<BulkConversationResult> => {
    try {
      const existing = await requireConversationAccess(item.conversationId, actor.id)
      if (macro) return await applyMacro(existing, macro)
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

  const results = await runLimited(input.items, runItem)

  for (const [userId, rows] of assigned) notifyConversationsAssigned(rows, userId, actor)
  const holds = results.flatMap((result) => (result.ok && result.undoMs ? [result.undoMs] : []))
  if (holds.length) scheduleReplyRelease(Math.max(...holds), holds.length)
  return results
}

export const bulkUndoRepliesSchema = z.object({
  items: z
    .array(z.object({ conversationId: z.string().min(1), messageId: z.string().min(1) }))
    .min(1)
    .max(SUPPORT_BULK_LIMIT),
})

/** Take back several held replies (#38, #41), each as its own undo route does. */
export async function undoRepliesBulk(
  actor: { id: string },
  items: z.infer<typeof bulkUndoRepliesSchema>['items']
): Promise<BulkConversationResult[]> {
  return runLimited(items, async ({ conversationId, messageId }) => {
    try {
      await requireConversationAccess(conversationId, actor.id)
      await undoConversationReply({ conversationId, messageId, userId: actor.id })
      return { conversationId, ok: true, changed: true }
    } catch (error) {
      return { conversationId, ok: false, error: itemError(error, conversationId) }
    }
  })
}
