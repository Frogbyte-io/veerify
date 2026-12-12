/**
 * What the agent prompt says about a task beyond its own row (Stage 12C): epic, labels, links, and from the planning
 * stages (#287) its checklist (12B), the tasks it needs and unlocks (12A) and its area (12G). Read in the caller's
 * transaction where the data is the task's own (epic, labels, links, checklist, the Start rule's readiness and area);
 * needs / unlocks go through `dependencyInfoOfTasks`, which hides tasks of projects the person cannot open.
 *
 * `agentRuleOf` gives `agentHandoffBlocker` its readiness and area inputs, so the panel and `handOffTask` apply the
 * same Start rule.
 */
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '~/server/database/drizzle'
import { epic, task, taskArea, taskChecklistItem, taskDependency, taskLink } from '~/server/database/schema/tasks'
import { labelsByTask } from '~/server/services/tasks/labels'
import { areasOfTasks, effectiveTaskAreaId } from '~/server/services/tasks/areas'
import { dependencyInfoOfTasks } from '~/server/services/tasks/dependencies'
import type { AgentHandoffRuleInput, AgentPromptInput, AgentPromptTaskRef } from '~/lib/agent-prompt'
import { readinessOf, type TaskDependencyRef } from '~/lib/task-dependencies'
import { formatEpicKey } from '~/lib/tasks'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export type AgentPromptContext = Pick<
  AgentPromptInput,
  'epic' | 'labels' | 'links' | 'checklist' | 'needs' | 'unlocks' | 'area'
>

/** Links in the prompt, oldest first; more are left out. */
export const AGENT_PROMPT_MAX_LINKS = 20
/** Checklist items in the prompt, in order; more are left out. */
export const AGENT_PROMPT_MAX_CHECKLIST = 100
/** Needed and unlocked tasks in the prompt, each; more are left out. */
export const AGENT_PROMPT_MAX_REFS = 20

type PromptRow = {
  id: string
  projectId: string | null
  ownerUserId?: string | null
  epicId: string | null
  areaId?: string | null
  status: string
}

/** What the caller already has from the task DTO: then only links and checklist are read. */
export type KnownPromptParts = {
  epic: AgentPromptContext['epic']
  labels: string[]
  needs?: TaskDependencyRef[]
  unlocks?: TaskDependencyRef[]
  area?: string | null
}

function toRefs(refs: TaskDependencyRef[]): AgentPromptTaskRef[] {
  return refs
    .slice(0, AGENT_PROMPT_MAX_REFS)
    .map((ref) => ({ key: ref.key, title: ref.title, done: ref.status === 'done' }))
}

export async function loadAgentPromptContext(
  row: PromptRow,
  /** The task key prefix of the task's space (VEER, ME), for the epic key. */
  keyPrefix: string,
  executor: Tx | typeof db = db,
  known?: KnownPromptParts,
  /** Who the prompt is for: needs and unlocks in projects they cannot open are left out. */
  viewerUserId?: string | null
): Promise<AgentPromptContext> {
  const [links, checklist] = await Promise.all([
    loadPromptLinks(row.id, executor),
    loadPromptChecklist(row.id, executor),
  ])
  if (known) {
    return {
      epic: known.epic,
      labels: [...known.labels].sort((a, b) => a.localeCompare(b)),
      links,
      checklist,
      needs: toRefs(known.needs ?? []),
      unlocks: toRefs((known.unlocks ?? []).filter((ref) => ref.status !== 'done')),
      area: known.area ?? null,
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
  const [deps, areas] = await Promise.all([
    dependencyInfoOfTasks([{ ...row, ownerUserId: row.ownerUserId ?? null }], viewerUserId),
    areasOfTasks([{ id: row.id, projectId: row.projectId, areaId: row.areaId ?? null, epicId: row.epicId }]),
  ])
  const info = deps.get(row.id)
  return {
    epic: epicRow ? { key: formatEpicKey(keyPrefix, epicRow.number), title: epicRow.title } : null,
    labels: (labels.get(row.id) ?? []).map((label) => label.name).sort((a, b) => a.localeCompare(b)),
    links,
    checklist,
    needs: toRefs(info?.needs ?? []),
    unlocks: toRefs((info?.unlocks ?? []).filter((ref) => ref.status !== 'done')),
    area: areas.get(row.id)?.name ?? null,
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

function loadPromptChecklist(taskId: string, executor: Tx | typeof db) {
  return executor
    .select({ text: taskChecklistItem.text, done: taskChecklistItem.done })
    .from(taskChecklistItem)
    .where(eq(taskChecklistItem.taskId, taskId))
    .orderBy(asc(taskChecklistItem.position), asc(taskChecklistItem.createdAt), asc(taskChecklistItem.id))
    .limit(AGENT_PROMPT_MAX_CHECKLIST)
}

/**
 * The Start rule's task inputs, read now: readiness (open needs, counting every need, also those the person cannot
 * open) and whether the task's effective area lets agents work on it (no area: any). Project tasks only.
 */
export async function agentRuleOf(
  row: { id: string; status: string },
  executor: Tx | typeof db = db
): Promise<Pick<AgentHandoffRuleInput, 'readiness' | 'agentArea'>> {
  const needed = alias(task, 'needed')
  const [[open], [area]] = await Promise.all([
    executor
      .select({ n: sql<number>`count(*)::int` })
      .from(taskDependency)
      .innerJoin(needed, eq(needed.id, taskDependency.needsTaskId))
      .where(and(eq(taskDependency.taskId, row.id), isNull(needed.deletedAt), ne(needed.status, 'done'))),
    executor
      .select({ agents: taskArea.agents })
      .from(task)
      .innerJoin(taskArea, and(eq(taskArea.id, effectiveTaskAreaId), eq(taskArea.projectId, task.projectId)))
      .where(eq(task.id, row.id))
      .limit(1),
  ])
  return { readiness: readinessOf(row.status, Number(open?.n ?? 0)), agentArea: area ? area.agents : null }
}
