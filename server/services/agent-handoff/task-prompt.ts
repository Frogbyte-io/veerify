/**
 * The Agent section of a task (Stage 12C): its prompt, whether it can be handed to the workspace agent now (and why
 * not), and the last handoff. The prompt is the one `handOffTask` sends (`buildAgentPrompt`, same context loader).
 */
import { and, desc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { taskActivity } from '~/server/database/schema/tasks'
import {
  AGENT_HANDOFF_SETUP_PATH,
  agentHandoffBlocker,
  agentHandoffBlockerText,
  buildAgentPrompt,
  type AgentHandoffBlocker,
} from '~/lib/agent-prompt'
import { PERSONAL_SPACE } from '~/lib/tasks'
import type { TaskDto } from '~/server/services/tasks/tasks'
import { userDisplayName } from '~/server/utils/user-display-name'
import { getAgentWebhook, taskCommentsUrl } from './index'
import { loadAgentPromptContext } from './prompt-context'

export type TaskAgentPromptDto = {
  prompt: string
  handoff: {
    available: boolean
    /** Why Start is not offered; null when it is. */
    reason: AgentHandoffBlocker | null
    /** One line for the reason; null when available. */
    message: string | null
    /** The workspace agent's name, when one is connected and on. */
    agentName: string | null
    /** Where agent handoff is set up (only with reason `no_webhook`). */
    setupUrl: string | null
  }
  /** The last successful handoff of this task, from its activity. */
  lastHandoff: { at: string; byUserId: string | null; byName: string | null; agent: string | null } | null
}

/** The task's page, as the handoff links it. */
export function taskPageUrl(baseUrl: string, key: string, projectId: string | null): string {
  const query = projectId ? `?project=${encodeURIComponent(projectId)}` : ''
  return `${baseUrl}/tasks/${encodeURIComponent(key)}${query}`
}

function keyPrefixOf(key: string): string {
  const dash = key.lastIndexOf('-')
  return dash > 0 ? key.slice(0, dash) : key
}

export async function getTaskAgentPrompt(params: {
  task: TaskDto
  /** The task's workspace; null for a personal task. */
  organizationId: string | null
  projectName: string | null
  baseUrl: string
}): Promise<TaskAgentPromptDto> {
  const { task } = params
  const personal = !task.projectId
  const [context, webhook, lastRows] = await Promise.all([
    loadAgentPromptContext(task, keyPrefixOf(task.key)),
    params.organizationId && !personal ? getAgentWebhook(params.organizationId) : Promise.resolve(null),
    personal
      ? Promise.resolve([])
      : db
          .select({
            at: taskActivity.createdAt,
            byUserId: taskActivity.actorUserId,
            byName: userDisplayName,
            data: taskActivity.data,
          })
          .from(taskActivity)
          .leftJoin(user, eq(user.id, taskActivity.actorUserId))
          .where(and(eq(taskActivity.taskId, task.id), eq(taskActivity.kind, 'handed_to_agent')))
          .orderBy(desc(taskActivity.createdAt))
          .limit(1),
  ])
  const prompt = buildAgentPrompt({
    key: task.key,
    title: task.title,
    description: task.description,
    url: taskPageUrl(params.baseUrl, task.key, task.projectId),
    project: personal ? null : { name: params.projectName ?? '' },
    commentsUrl: taskCommentsUrl(params.baseUrl, task.projectId ?? PERSONAL_SPACE, task.key),
    ...context,
  })
  const webhookActive = Boolean(webhook?.enabled)
  const reason = agentHandoffBlocker({ personal, status: task.status, webhookActive })
  const last = lastRows[0]
  const agent = last && typeof last.data?.agent === 'string' ? last.data.agent : null
  return {
    prompt,
    handoff: {
      available: reason === null,
      reason,
      message: reason ? agentHandoffBlockerText(reason) : null,
      agentName: webhookActive ? webhook!.name : null,
      setupUrl: reason === 'no_webhook' ? AGENT_HANDOFF_SETUP_PATH : null,
    },
    lastHandoff: last
      ? { at: last.at.toISOString(), byUserId: last.byUserId, byName: last.byUserId ? last.byName : null, agent }
      : null,
  }
}
