/**
 * What the agent prompt says about a task beyond its own row (Stage 12C): epic, labels, links, and from the planning
 * stages (#287) its checklist (12B), the tasks it needs and unlocks (12A) and its area (12G). Epic, labels, links and
 * checklist are read with the caller's executor (the handoff's transaction); needs / unlocks and the area come from
 * `loadPromptLinkedParts`, which reads through the pool (`dependencyInfoOfTasks` hides tasks of projects the person
 * cannot open), so a caller holding a transaction reads them before it opens one and passes them in.
 *
 * `agentRuleOf` gives `agentHandoffBlocker` its readiness and area inputs, so the panel and `handOffTask` apply the
 * same Start rule.
 */
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '~/server/database/drizzle'
import { epic, task, taskArea, taskChecklistItem, taskDependency, taskLink } from '~/server/database/schema/tasks'
import { labelsByTask } from '~/server/services/tasks/labels'
import { areasOfTasks } from '~/server/services/tasks/areas'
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

/** Needs, unlocks (as `viewerUserId` may see them) and the effective area's name, through the pool. */
export async function loadPromptLinkedParts(
  row: PromptRow,
  viewerUserId: string | null
): Promise<Pick<KnownPromptParts, 'needs' | 'unlocks' | 'area'>> {
  const [deps, areas] = await Promise.all([
    dependencyInfoOfTasks([{ ...row, ownerUserId: row.ownerUserId ?? null }], viewerUserId),
    areasOfTasks([{ id: row.id, projectId: row.projectId, areaId: row.areaId ?? null, epicId: row.epicId }]),
  ])
  const info = deps.get(row.id)
  return { needs: info?.needs ?? [], unlocks: info?.unlocks ?? [], area: areas.get(row.id)?.name ?? null }
}

export async function loadAgentPromptContext(
  row: PromptRow,
  /** The task key prefix of the task's space (VEER, ME), for the epic key. */
  keyPrefix: string,
  executor: Tx | typeof db = db,
  /** Everything the task DTO already carries: then only links and the checklist are read. */
  known?: KnownPromptParts,
  /** Needs, unlocks and area read beforehand (`loadPromptLinkedParts`); else read here through the pool. */
  linked?: Pick<KnownPromptParts, 'needs' | 'unlocks' | 'area'>,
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
  const parts = linked ?? (await loadPromptLinkedParts(row, viewerUserId ?? null))
  return {
    epic: epicRow ? { key: formatEpicKey(keyPrefix, epicRow.number), title: epicRow.title } : null,
    labels: (labels.get(row.id) ?? []).map((label) => label.name).sort((a, b) => a.localeCompare(b)),
    links,
    checklist,
    needs: toRefs(parts.needs ?? []),
    unlocks: toRefs((parts.unlocks ?? []).filter((ref) => ref.status !== 'done')),
    area: parts.area ?? null,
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
 * The Start rule's task inputs, read now with `executor`: readiness (open needs, counting every need, also those the
 * person cannot open; taken from `known.readiness` when the caller has it) and whether the task's effective area lets
 * agents work on it (no area: any). The effective area is as `areasOfTasks` has it: the task's own area of its
 * project, else its epic's, else that epic's parent's. Project tasks only.
 */
export async function agentRuleOf(
  row: { id: string; status: string },
  executor: Tx | typeof db = db,
  known: { readiness?: AgentHandoffRuleInput['readiness'] } = {}
): Promise<Pick<AgentHandoffRuleInput, 'readiness' | 'agentArea'>> {
  const needed = alias(task, 'needed')
  const openNeeds =
    known.readiness !== undefined
      ? null
      : executor
          .select({ n: sql<number>`count(*)::int` })
          .from(taskDependency)
          .innerJoin(needed, eq(needed.id, taskDependency.needsTaskId))
          .where(and(eq(taskDependency.taskId, row.id), isNull(needed.deletedAt), ne(needed.status, 'done')))
  // Only areas of the task's own project count, at every step (a stale id from before a move is skipped).
  const areaId = sql`coalesce(
    (select own.id from ${taskArea} own where own.id = ${task.areaId} and own.project_id = ${task.projectId}),
    (select coalesce(ea.id, pa.id)
       from ${epic} e
       left join ${taskArea} ea on ea.id = e.area_id and ea.project_id = e.project_id
       left join ${epic} p on p.id = e.parent_epic_id and p.project_id = e.project_id
       left join ${taskArea} pa on pa.id = p.area_id and pa.project_id = p.project_id
      where e.id = ${task.epicId} and e.project_id = ${task.projectId}))`
  const [openRows, [area]] = await Promise.all([
    openNeeds ?? Promise.resolve(null),
    executor
      .select({ agents: taskArea.agents })
      .from(task)
      .innerJoin(taskArea, eq(taskArea.id, areaId))
      .where(eq(task.id, row.id))
      .limit(1),
  ])
  const readiness = openRows ? readinessOf(row.status, Number(openRows[0]?.n ?? 0)) : (known.readiness ?? null)
  return { readiness, agentArea: area ? area.agents : null }
}
