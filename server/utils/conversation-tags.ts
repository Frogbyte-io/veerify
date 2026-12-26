/** Adding and removing a conversation's tags, shared by the tag routes and the bulk route. */
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import {
  contact,
  conversation,
  conversationMessage,
  conversationTag,
  supportTag,
} from '~/server/database/schema/support'
import { announceConversationUpdated, type ConversationRow } from '~/server/utils/conversation-update'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { resolveSlaAssignment } from '~/server/utils/sla-assignment'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** SLA policies can match on tags: assign the one that fits the conversation's tags as they are now. */
async function reassignSla(tx: Tx, row: ConversationRow): Promise<void> {
  const [contactRow] = await tx
    .select({ companyId: contact.companyId })
    .from(contact)
    .where(eq(contact.id, row.contactId))
    .limit(1)
  const tags = await tx
    .select({ tagId: conversationTag.tagId })
    .from(conversationTag)
    .where(eq(conversationTag.conversationId, row.id))
  const now = new Date()
  const sla = await resolveSlaAssignment(
    {
      projectId: row.projectId,
      inboxId: row.inboxId,
      priority: row.priority,
      companyId: contactRow?.companyId,
      tagIds: tags.map((tag) => tag.tagId),
      start: now,
      includeNextResponse: Boolean(row.firstResponseAt),
      conversation: row,
    },
    tx
  )
  await tx
    .update(conversation)
    .set({
      ...(sla ?? { slaPolicyId: null, firstResponseDueAt: null, nextResponseDueAt: null, resolutionDueAt: null }),
      updatedAt: now,
    })
    .where(eq(conversation.id, row.id))
}

async function lockConversation(tx: Tx, id: string): Promise<ConversationRow | null> {
  const [row] = await tx.select().from(conversation).where(eq(conversation.id, id)).for('update')
  return row ?? null
}

/**
 * Add or remove one tag, with its activity message in the same transaction. Returns the new tag link, or null when
 * there was nothing to change (already on the conversation, or not on it). The caller has checked access; a tag of
 * another project is refused here (400).
 */
export async function changeConversationTag(input: {
  existing: ConversationRow
  tagId: string
  change: 'add' | 'remove'
  actorUserId: string
}): Promise<{ changed: boolean; tag: typeof conversationTag.$inferSelect | null }> {
  const { existing, tagId, change, actorUserId } = input

  const link = await db.transaction(async (tx) => {
    // Tag before conversation, the order deleting a tag takes them in (its links cascade, then the SLAs are redone).
    const [tag] = await tx.select().from(supportTag).where(eq(supportTag.id, tagId)).for('key share')
    // A foreign key proves the tag exists, not that it belongs to this
    // conversation's project - without this check one project could tag another
    // project's conversation.
    if (change === 'add' && (!tag || tag.projectId !== existing.projectId)) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Tag is not part of this project'),
      })
    }
    const locked = await lockConversation(tx, existing.id)
    if (!locked) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'Conversation not found'),
      })
    }
    const [row] =
      change === 'add'
        ? await tx
            .insert(conversationTag)
            .values({ id: randomUUID(), conversationId: existing.id, tagId, createdAt: new Date() })
            .onConflictDoNothing()
            .returning()
        : await tx
            .delete(conversationTag)
            .where(and(eq(conversationTag.conversationId, existing.id), eq(conversationTag.tagId, tagId)))
            .returning()
    if (!row) return null

    await tx.insert(conversationMessage).values({
      id: randomUUID(),
      conversationId: existing.id,
      kind: 'activity',
      body: `${change === 'add' ? 'Added' : 'Removed'} the tag ${tag?.name ?? tagId}.`,
      senderKind: 'system',
      senderUserId: actorUserId,
      isPrivate: true,
      createdAt: new Date(),
    })
    await reassignSla(tx, locked)
    return row
  })
  if (!link) return { changed: false, tag: null }

  // `conversation.updated` rather than a bespoke type - envelopes carry no
  // detail and clients refetch, so reusing the type PATCH already emits
  // means the UI needs no new handler.
  await announceConversationUpdated(existing, actorUserId)

  // Automation may add/remove tags. Re-read after it completes so the SLA
  // assignment reflects the final tag set rather than the pre-automation set.
  if (change === 'add') {
    await db.transaction(async (tx) => {
      const current = await lockConversation(tx, existing.id)
      if (current) await reassignSla(tx, current)
    })
  }
  return { changed: true, tag: link }
}
