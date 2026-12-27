import { userDisplayName } from '~/server/utils/user-display-name'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import {
  conversation,
  conversationMessage,
  conversationStatusEvent,
  supportInbox,
} from '~/server/database/schema/support'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'

/**
 * Activity messages for the Chatwoot-style inline event feed (`design.md` →
 * Stage 02 → API → "Activity messages"). `kind: 'activity'` rows live in the
 * same `conversationMessage` table as replies and notes, ordered by
 * `createdAt` alongside them - there is deliberately no separate audit table.
 *
 * `isPrivate: true` on every row here: "assigned to Bob" / "status →
 * resolved" is operational detail, not something a future customer-facing
 * view (Stage 10's portal) should show. Not specified in `design.md`; this is
 * the conservative reading, flagged for confirmation like the SUP-02-1 tag
 * columns.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export interface ConversationChange {
  field: 'status' | 'priority' | 'assigneeUserId' | 'behaviour'
  from: string | null
  to: string | null
}

/**
 * Fields whose change is worth an inline activity entry. `subject` is
 * deliberately absent: it is updatable, but renaming a ticket is not an
 * operational event the thread should narrate.
 */
const TRACKED_FIELDS = ['status', 'priority', 'assigneeUserId', 'behaviour'] as const

export interface ConversationPatch {
  status?: string
  /** When a snoozed conversation comes back (#39); only with status `snoozed`. Null: until the customer replies. */
  snoozedUntil?: Date | null
  priority?: string | null
  assigneeUserId?: string | null
  subject?: string | null
  behaviour?: string
}

interface ConversationState {
  status?: string | null
  snoozedUntil?: Date | null
  priority?: string | null
  assigneeUserId?: string | null
  subject?: string | null
  behaviour?: string | null
}

export interface ConversationPatchDiff {
  changes: ConversationChange[]
  updates: Record<string, unknown>
}

export interface ConversationStatusEventInput {
  projectId: string
  inboxId: string
  conversationId: string
  fromStatus: string | null
  toStatus: string
  actorUserId: string | null
  occurredAt: Date
}

/**
 * Lock a conversation for a change that also writes its status event, in the order deleting a project or inbox takes
 * its locks: project, inbox, conversation (#241). The event's foreign keys lock the project and inbox, so locking only
 * the conversation first can deadlock with a deletion. Null when the conversation is gone or moved to another inbox
 * since `ref` was read.
 */
export async function lockConversationInOrder(
  tx: Tx,
  ref: { id: string; projectId: string; inboxId: string }
): Promise<typeof conversation.$inferSelect | null> {
  await tx.select({ id: project.id }).from(project).where(eq(project.id, ref.projectId)).for('key share')
  await tx.select({ id: supportInbox.id }).from(supportInbox).where(eq(supportInbox.id, ref.inboxId)).for('key share')
  const [row] = await tx.select().from(conversation).where(eq(conversation.id, ref.id)).for('update')
  return row && row.projectId === ref.projectId && row.inboxId === ref.inboxId ? row : null
}

/** Append one immutable status transition in the caller's transaction. */
export async function recordConversationStatusEvent(tx: Tx, input: ConversationStatusEventInput): Promise<void> {
  await tx.insert(conversationStatusEvent).values({
    id: randomUUID(),
    ...input,
    createdAt: new Date(),
  })
}

export interface ApplyConversationStatusTransitionInput {
  conversationId: string
  projectId: string
  inboxId: string
  toStatus: string
  actorUserId: string | null
  occurredAt: Date
}

/**
 * Apply one automation/inbound-style status transition atomically. The row is
 * locked and re-read inside the transaction so repeated actions cannot emit
 * duplicate no-op events, and the resolvedAt semantics stay next to the
 * activity/event writes they describe.
 */
export async function applyConversationStatusTransition(
  tx: Tx,
  input: ApplyConversationStatusTransitionInput
): Promise<boolean> {
  const [existing] = await tx
    .select({ status: conversation.status })
    .from(conversation)
    .where(eq(conversation.id, input.conversationId))
    .for('update')
    .limit(1)

  if (!existing) return false

  const { changes, updates } = diffConversationPatch(
    { status: existing.status },
    { status: input.toStatus },
    input.occurredAt
  )
  if (changes.length === 0) return false

  await tx
    .update(conversation)
    .set({ ...updates, lastActivityAt: input.occurredAt, updatedAt: input.occurredAt })
    .where(eq(conversation.id, input.conversationId))
  await recordConversationActivity(tx, input.conversationId, changes, input.actorUserId)

  const statusChange = changes.find((change) => change.field === 'status')
  if (statusChange) {
    await recordConversationStatusEvent(tx, {
      projectId: input.projectId,
      inboxId: input.inboxId,
      conversationId: input.conversationId,
      fromStatus: statusChange.from,
      toStatus: statusChange.to as string,
      actorUserId: input.actorUserId,
      occurredAt: input.occurredAt,
    })
  }

  return true
}

/**
 * Work out what a PATCH actually changes. Pure, so the semantics below are
 * unit-testable without a database:
 *
 * - A field absent from the patch is untouched (absent != null; explicitly
 *   sending null clears the field and *is* a change).
 * - A field present but equal to the current value is not a change - re-sending
 *   the same status must not spam the thread with activity messages that say
 *   nothing happened.
 * - `resolvedAt` is stamped when the conversation reaches a terminal status and
 *   cleared when it is reopened, so a reopened-then-resolved ticket measures
 *   from its second resolution. Stage 06's SLA resolution metric and Stage 08's
 *   CSAT attribution both read it.
 */
export function diffConversationPatch(
  existing: ConversationState,
  patch: ConversationPatch,
  now: Date
): ConversationPatchDiff {
  const changes: ConversationChange[] = []
  const updates: Record<string, unknown> = {}

  for (const field of TRACKED_FIELDS) {
    if (!(field in patch)) continue

    const next = patch[field] ?? null
    const previous = existing[field] ?? null
    if (next === previous) continue

    updates[field] = next
    changes.push({ field, from: previous, to: next })
  }

  if ('subject' in patch && (patch.subject ?? null) !== (existing.subject ?? null)) {
    updates.subject = patch.subject ?? null
  }

  if ('status' in updates) {
    updates.resolvedAt = updates.status === 'resolved' || updates.status === 'closed' ? now : null
  }
  // A snooze's wake time lives only while the conversation is snoozed: set with it, cleared by any other status.
  const nextStatus = (updates.status as string | undefined) ?? existing.status
  if (nextStatus === 'snoozed') {
    const previousUntil = existing.snoozedUntil ?? null
    if ('snoozedUntil' in patch && (patch.snoozedUntil?.getTime() ?? null) !== (previousUntil?.getTime() ?? null)) {
      updates.snoozedUntil = patch.snoozedUntil ?? null
    }
  } else if ('status' in updates) {
    updates.snoozedUntil = null
  }

  return { changes, updates }
}

async function describeChange(tx: Tx, change: ConversationChange): Promise<string> {
  switch (change.field) {
    case 'status':
      return `Status changed from ${change.from} to ${change.to}.`

    case 'priority':
      if (!change.to) return `Priority cleared.`
      return `Priority set to ${change.to}.`

    case 'assigneeUserId': {
      if (!change.to) return `Unassigned.`
      const [assignee] = await tx.select({ name: userDisplayName }).from(user).where(eq(user.id, change.to)).limit(1)
      return `Assigned to ${assignee?.name ?? change.to}.`
    }

    case 'behaviour':
      return change.to === 'helpdesk' ? 'Turned this into a support case.' : 'Turned this into plain mail.'
  }
}

/**
 * One `activity` message for everything a macro changed (#41). An assignment keeps the structured `change` a single
 * one has, so the MCP event producer (`inbox.conversation.assigned`) sees it.
 */
export async function recordMacroActivity(
  tx: Tx,
  input: {
    conversationId: string
    macro: { id: string; name: string }
    changes: ConversationChange[]
    addedTags: string[]
    actorUserId: string
  }
): Promise<void> {
  const parts: string[] = []
  for (const change of input.changes) {
    const text = (await describeChange(tx, change)).replace(/\.$/, '')
    parts.push(text[0]!.toLowerCase() + text.slice(1))
  }
  if (input.addedTags.length) {
    parts.push(`added the ${input.addedTags.length === 1 ? 'tag' : 'tags'} ${input.addedTags.join(', ')}`)
  }
  if (!parts.length) return
  const assignment = input.changes.find((change) => change.field === 'assigneeUserId')
  await tx.insert(conversationMessage).values({
    id: randomUUID(),
    conversationId: input.conversationId,
    kind: 'activity',
    body: `Ran the macro ${input.macro.name}: ${parts.join(', ')}.`,
    senderKind: 'system',
    senderUserId: input.actorUserId,
    isPrivate: true,
    metadata: {
      macro: { id: input.macro.id, name: input.macro.name },
      ...(assignment ? { change: { field: assignment.field, from: assignment.from, to: assignment.to } } : {}),
    },
    createdAt: new Date(),
  })
}

/**
 * Insert one `activity` message per change. Must run inside the same
 * transaction as the conversation update it describes, so the two can never
 * diverge (an update that "succeeds" with no matching activity row, or vice
 * versa).
 */
export async function recordConversationActivity(
  tx: Tx,
  conversationId: string,
  changes: ConversationChange[],
  actorUserId: string | null
): Promise<void> {
  if (changes.length === 0) return

  const now = new Date()

  for (const change of changes) {
    const body = await describeChange(tx, change)

    await tx.insert(conversationMessage).values({
      id: randomUUID(),
      conversationId,
      kind: 'activity',
      body,
      senderKind: 'system',
      senderUserId: actorUserId,
      isPrivate: true,
      // Structured copy of the change (read by MCP event producers, e.g. inbox.conversation.assigned).
      metadata: { change: { field: change.field, from: change.from, to: change.to } },
      createdAt: now,
    })
  }
}
