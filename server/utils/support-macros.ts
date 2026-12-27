/** Inbox macros (#41): their input, their list and turning one into the changes it makes. */
import { asc, eq, inArray } from 'drizzle-orm'
import { createError } from 'h3'
import { z } from 'zod'
import {
  SUPPORT_MACRO_MAX_TAGS,
  SUPPORT_MACRO_PRIORITIES,
  SUPPORT_MACRO_STATUSES,
  type ResolvedSupportMacro,
  type SupportMacro,
  type SupportMacroActions,
} from '~/lib/support-macros'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { supportMacro, supportTag } from '~/server/database/schema/support'
import type { ConversationUpdatePatch } from '~/server/utils/conversation-update'
import { hasProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { userDisplayName } from '~/server/utils/user-display-name'

export type SupportMacroRow = typeof supportMacro.$inferSelect

export const supportMacroInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    actions: z
      .object({
        status: z.enum(SUPPORT_MACRO_STATUSES).optional(),
        priority: z.enum(SUPPORT_MACRO_PRIORITIES).nullable().optional(),
        assignTo: z.string().min(1).optional(),
        addTagIds: z.array(z.string().min(1)).max(SUPPORT_MACRO_MAX_TAGS).optional(),
      })
      .strict(),
    reply: z.string().trim().min(1).max(50000).nullable().optional(),
  })
  .strict()

function fail(statusCode: 400 | 404 | 409, message: string) {
  const status = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict' }[statusCode]
  const code = { 400: ErrorCode.VALIDATION_ERROR, 404: ErrorCode.NOT_FOUND, 409: ErrorCode.CONFLICT }[statusCode]
  return createError({ statusCode, statusMessage: status, data: createErrorResponse(code, message) })
}

export const duplicateMacroNameError = () => fail(409, 'A macro with this name already exists in the project')

const hasActions = (actions: SupportMacroActions) =>
  actions.status !== undefined ||
  actions.priority !== undefined ||
  actions.assignTo !== undefined ||
  Boolean(actions.addTagIds?.length)

/** A macro does something, its new tags are the project's and its person can open the project (400 otherwise). */
export async function assertValidMacro(
  projectId: string,
  macro: { actions: SupportMacroActions; reply: string | null }
): Promise<void> {
  const { assignTo, addTagIds = [] } = macro.actions
  if (!hasActions(macro.actions) && !macro.reply) throw fail(400, 'Add a reply or at least one change')
  if (assignTo && assignTo !== 'me' && assignTo !== 'none' && !(await hasProjectAccess(projectId, assignTo))) {
    throw fail(400, 'Assignee is not a member of this project')
  }
  if (addTagIds.length) {
    const tags = await db
      .select({ id: supportTag.id, projectId: supportTag.projectId })
      .from(supportTag)
      .where(inArray(supportTag.id, addTagIds))
    if (addTagIds.some((id) => tags.find((tag) => tag.id === id)?.projectId !== projectId)) {
      throw fail(400, 'Tag is not part of this project')
    }
  }
}

/** Macros with the names of their tags and person. Tags deleted since are left out. */
export async function presentMacros(rows: SupportMacroRow[]): Promise<SupportMacro[]> {
  const tagIds = [...new Set(rows.flatMap((row) => row.actions.addTagIds ?? []))]
  const userIds = [...new Set(rows.flatMap((row) => row.actions.assignTo ?? []))].filter(
    (id) => id !== 'me' && id !== 'none'
  )
  const tags = tagIds.length
    ? await db
        .select({ id: supportTag.id, name: supportTag.name, color: supportTag.color, projectId: supportTag.projectId })
        .from(supportTag)
        .where(inArray(supportTag.id, tagIds))
    : []
  const people = userIds.length
    ? await db.select({ id: user.id, name: userDisplayName }).from(user).where(inArray(user.id, userIds))
    : []
  return rows.map((row) => {
    const own = tags.filter((tag) => tag.projectId === row.projectId && row.actions.addTagIds?.includes(tag.id))
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      actions: { ...row.actions, ...(row.actions.addTagIds ? { addTagIds: own.map((tag) => tag.id) } : {}) },
      reply: row.reply,
      assigneeName: people.find((person) => person.id === row.actions.assignTo)?.name ?? null,
      tags: own.map(({ id, name, color }) => ({ id, name, color })),
      updatedAt: row.updatedAt.toISOString(),
    }
  })
}

export async function listMacros(projectId: string): Promise<SupportMacro[]> {
  return presentMacros(
    await db.select().from(supportMacro).where(eq(supportMacro.projectId, projectId)).orderBy(asc(supportMacro.name))
  )
}

/** The macro, or 404. The caller checks access to its project. */
export async function loadMacro(id: string): Promise<SupportMacroRow> {
  const [row] = await db.select().from(supportMacro).where(eq(supportMacro.id, id)).limit(1)
  if (!row) throw fail(404, 'Macro not found')
  return row
}

/** What the macro changes when `actorUserId` runs it. 400 when the person it assigns to lost access to the project. */
export async function resolveMacro(row: SupportMacroRow, actorUserId: string): Promise<ResolvedSupportMacro> {
  const { status, priority, assignTo, addTagIds = [] } = row.actions
  const patch: ResolvedSupportMacro['patch'] = {}
  if (status) patch.status = status
  if (status === 'snoozed') patch.snoozedUntil = null
  if (priority !== undefined) patch.priority = priority
  if (assignTo !== undefined) {
    const assignee = assignTo === 'none' ? null : assignTo === 'me' ? actorUserId : assignTo
    if (assignee && !(await hasProjectAccess(row.projectId, assignee))) {
      throw fail(400, `The macro ${row.name} assigns to someone who can no longer open this project. Edit the macro.`)
    }
    patch.assigneeUserId = assignee
  }
  return { id: row.id, name: row.name, patch, addTagIds }
}

/** A macro runs on conversations of its own project, outside Spam and Trash. */
export function assertMacroFits(
  macro: { projectId: string },
  target: { projectId: string; spamAt: Date | null; deletedAt: Date | null }
): void {
  if (macro.projectId !== target.projectId) throw fail(400, 'This macro belongs to another project')
  if (target.spamAt || target.deletedAt) throw fail(409, 'Macros do not run on conversations in Spam or Trash')
}

/** What a reply's macro and its "send and resolve" change together: resolving wins over the macro's own status. */
export function macroPatch(macro: ResolvedSupportMacro | null | undefined, resolve?: boolean): ConversationUpdatePatch {
  if (!resolve) return { ...macro?.patch }
  const { snoozedUntil: _snoozedUntil, ...patch } = macro?.patch ?? {}
  return { ...patch, status: 'resolved' }
}
