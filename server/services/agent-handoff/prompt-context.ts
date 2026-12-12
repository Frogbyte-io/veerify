/**
 * What the agent prompt says about a task beyond its own row (Stage 12C): epic, labels and links. Read in the caller's
 * transaction, so the handoff payload is built from the same snapshot it locked.
 *
 * Planning stages extend the prompt here: they read their part (checklist, needs / unlocks, area) and return it in
 * the matching optional field of `AgentPromptContext`; `buildAgentPrompt` (`lib/agent-prompt.ts`) prints it.
 */
import { and, asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { epic, taskLink } from '~/server/database/schema/tasks'
import { labelsByTask } from '~/server/services/tasks/labels'
import type { AgentPromptInput } from '~/lib/agent-prompt'
import { formatEpicKey } from '~/lib/tasks'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export type AgentPromptContext = Pick<
  AgentPromptInput,
  'epic' | 'labels' | 'links' | 'checklist' | 'needs' | 'unlocks' | 'area'
>

/** Links in the prompt, oldest first; more are left out. */
export const AGENT_PROMPT_MAX_LINKS = 20

export async function loadAgentPromptContext(
  row: { id: string; projectId: string | null; epicId: string | null },
  /** The task key prefix of the task's space (VEER, ME), for the epic key. */
  keyPrefix: string,
  executor: Tx | typeof db = db,
  /**
   * The epic and labels when the caller already has them (the task DTO carries both): then only the links are read.
   */
  known?: { epic: AgentPromptContext['epic']; labels: string[] }
): Promise<AgentPromptContext> {
  if (known) {
    return {
      epic: known.epic,
      labels: [...known.labels].sort((a, b) => a.localeCompare(b)),
      links: await loadPromptLinks(row.id, executor),
    }
  }
  const [epicRow] =
    row.projectId && row.epicId
      ? await executor
          .select({ number: epic.number, title: epic.title })
          .from(epic)
          .where(and(eq(epic.id, row.epicId), eq(epic.projectId, row.projectId)))
          .limit(1)
      : []
  const labels = await labelsByTask([row], executor)
  const links = await loadPromptLinks(row.id, executor)
  return {
    epic: epicRow ? { key: formatEpicKey(keyPrefix, epicRow.number), title: epicRow.title } : null,
    labels: (labels.get(row.id) ?? []).map((label) => label.name).sort((a, b) => a.localeCompare(b)),
    links,
  }
}

function loadPromptLinks(taskId: string, executor: Tx | typeof db) {
  return executor
    .select({ url: taskLink.url, title: taskLink.title })
    .from(taskLink)
    .where(eq(taskLink.taskId, taskId))
    .orderBy(asc(taskLink.createdAt), asc(taskLink.id))
    .limit(AGENT_PROMPT_MAX_LINKS)
}
