/**
 * After a plan proposal is stored (Stage 12I, #289): open Plan suggestions panels hear `plan.changed`, and the
 * project's admins get an in-app notification linking to Tasks → Map → Plan with AI.
 */
import { and, eq, gt, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { notification } from '~/server/database/schema/notifications'
import type { PlanProposalSource } from '~/lib/task-plan'
import { createLogger } from '~/server/utils/logger'
import { createNotification, prefersNotification } from '~/server/utils/notifications'
import { listProjectMembers } from '~/server/utils/project-summary'
import { safeErrorFields } from '~/server/utils/safe-error'
import { publishPlanChanged } from '~/server/utils/task-realtime'

const logger = createLogger('tasks')

/** An admin with an unread plan notification of the project from this recent is not told again (agents send bursts). */
export const PLAN_NOTIFY_QUIET_MS = 60 * 60 * 1000

/** Tasks → Map of the project with the Plan suggestions panel open (`pages/tasks/index.vue`, `?plan=1`). */
export function planPanelLink(projectId: string): string {
  const query = new URLSearchParams({ view: 'all', project: projectId, layout: 'map', plan: '1' })
  return `/tasks?${query.toString()}`
}

/** The notification's text: who proposed what, in one line. */
export function planProposedText(params: {
  source: PlanProposalSource
  actorName: string | null
  projectName: string
  changes: number
}): { title: string; body: string } {
  const who = params.actorName || 'Someone'
  const count = `${params.changes} ${params.changes === 1 ? 'change' : 'changes'}`
  return {
    title: `Plan suggestions for ${params.projectName}`,
    body:
      params.source === 'ai'
        ? `${who} asked Plan with AI: ${count} to review`
        : `${who} proposed ${count} through the API (an agent). Nothing changes until someone applies them`,
  }
}

/**
 * Publishes `plan.changed` and notifies the project's admins (workspace owners/admins and project admins), honouring
 * their `taskPlanSuggestions` switch. Whoever asked Plan with AI is not told about their own run; an admin whose own
 * agent (personal key) proposed is, since the agent works on its own. An admin who still has an unread plan
 * notification of the project from the last hour is not told again. Never throws: the proposal is already stored.
 */
export async function announcePlanProposal(params: {
  projectId: string
  source: PlanProposalSource
  actorUserId: string
  changes: number
}): Promise<void> {
  // publishRealtime logs its own failures and never throws.
  await publishPlanChanged(params.projectId)
  try {
    const [proj] = await db.select().from(project).where(eq(project.id, params.projectId)).limit(1)
    if (!proj) return
    const members = await listProjectMembers(proj)
    const actorName = members.find((entry) => entry.userId === params.actorUserId)?.name ?? null
    const adminIds = members
      .filter((entry) => entry.role === 'admin' && (params.source === 'agent' || entry.userId !== params.actorUserId))
      .map((entry) => entry.userId)
    if (!adminIds.length) return
    const [people, unread] = await Promise.all([
      db.select({ id: user.id, settings: user.settings }).from(user).where(inArray(user.id, adminIds)),
      db
        .select({ userId: notification.userId })
        .from(notification)
        .where(
          and(
            inArray(notification.userId, adminIds),
            eq(notification.type, 'task_plan_proposed'),
            eq(notification.projectId, params.projectId),
            eq(notification.isRead, false),
            gt(notification.createdAt, new Date(Date.now() - PLAN_NOTIFY_QUIET_MS))
          )
        ),
    ])
    const told = new Set(unread.map((row) => row.userId))
    const text = planProposedText({ ...params, actorName, projectName: proj.name })
    await Promise.allSettled(
      people
        .filter((person) => !told.has(person.id) && prefersNotification(person.settings, 'task_plan_proposed'))
        .map((person) =>
          createNotification({
            userId: person.id,
            type: 'task_plan_proposed',
            ...text,
            link: planPanelLink(params.projectId),
            projectId: params.projectId,
            actorUserId: params.actorUserId,
            actorName: actorName ?? undefined,
          })
        )
    )
  } catch (error) {
    logger.error('Could not notify about a plan proposal', { projectId: params.projectId, ...safeErrorFields(error) })
  }
}
