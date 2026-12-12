/**
 * The agent prompt for a task (Stage 12C, VEER-57): the one text an agent gets, whether it is copied from the task
 * panel or sent by the agent handoff (`server/services/agent-handoff/`). Pure, so the server builds it the same way
 * for the panel (`GET …/agent-prompt`) and the webhook payload.
 *
 * Planning stages add to it by filling the optional inputs (checklist, needs / unlocks, area) in
 * `loadAgentPromptContext` (`server/services/agent-handoff/prompt-context.ts`); the builder already prints them.
 */

export type AgentPromptTaskRef = { key: string; title: string; done: boolean }

export type AgentPromptInput = {
  key: string
  title: string
  description: string
  /** The task's page. */
  url: string
  /** Null for a personal task. */
  project: { name: string } | null
  /** Where the agent posts its report (the task's comments route). */
  commentsUrl: string
  epic?: { key: string; title: string } | null
  /** Label names. */
  labels?: string[]
  links?: { url: string; title: string | null }[]
  /** A note from the person handing the task off. */
  note?: { text: string; from: string } | null
  /** Checklist items (12B). */
  checklist?: { text: string; done: boolean }[]
  /** Tasks this one needs (12A). */
  needs?: AgentPromptTaskRef[]
  /** Tasks waiting on this one (12A). */
  unlocks?: AgentPromptTaskRef[]
  /** The task's area name (12G). */
  area?: string | null
}

const present = <T>(items: T[] | undefined | null): items is T[] => Array.isArray(items) && items.length > 0

export function buildAgentPrompt(input: AgentPromptInput): string {
  const where = [
    input.project ? `Project: ${input.project.name}` : 'Personal task',
    input.epic ? `Epic: ${input.epic.key} ${input.epic.title}` : '',
    input.area ? `Area: ${input.area}` : '',
    `Link: ${input.url}`,
  ]
    .filter(Boolean)
    .join('. ')
  const sections = [
    `Work on Veerify task ${input.key}: ${input.title}`,
    where,
    present(input.labels) ? `Labels: ${input.labels.join(', ')}` : '',
    input.description.trim() ? `\nDescription:\n${input.description.trim()}` : '',
    present(input.checklist)
      ? `\nChecklist (say which items you finished when you report back):\n${input.checklist
          .map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`)
          .join('\n')}`
      : '',
    present(input.needs)
      ? `\nFinished before this: ${input.needs
          .map((ref) => `${ref.key} ${ref.title} (${ref.done ? 'done' : 'still open'})`)
          .join('; ')}`
      : '',
    present(input.unlocks)
      ? `\nWaiting on this task: ${input.unlocks.map((ref) => `${ref.key} ${ref.title}`).join('; ')}`
      : '',
    present(input.links)
      ? `\nLinks:\n${input.links.map((link) => (link.title ? `${link.title}: ${link.url}` : link.url)).join('\n')}`
      : '',
    input.note?.text ? `\nNote from ${input.note.from}:\n${input.note.text}` : '',
    `\nWhen you are done (or blocked), report back by commenting on the task: POST ${input.commentsUrl} with JSON {"body": "..."} and your own Veerify personal API key (Authorization: Bearer vfy_usr_...).`,
  ]
  return sections.filter(Boolean).join('\n')
}

/** The most an edited prompt may hold. */
export const AGENT_PROMPT_MAX_LENGTH = 20_000

/** Why a task is not offered to the workspace agent; null when it can be handed off. */
export type AgentHandoffBlocker = 'personal' | 'done' | 'blocked' | 'area' | 'no_webhook'

export type AgentHandoffRuleInput = {
  personal: boolean
  status: string
  /** The workspace has an agent webhook that is switched on. */
  webhookActive: boolean
  /** From dependencies (12A); absent or null: not blocked. */
  readiness?: 'ready' | 'blocked' | null
  /** Whether the task's area is one an agent can work in (12G); absent or null: any area. */
  agentArea?: boolean | null
}

export function agentHandoffBlocker(input: AgentHandoffRuleInput): AgentHandoffBlocker | null {
  if (input.personal) return 'personal'
  if (input.status === 'done') return 'done'
  if (input.readiness === 'blocked') return 'blocked'
  if (input.agentArea === false) return 'area'
  if (!input.webhookActive) return 'no_webhook'
  return null
}

/** One line saying why Start is not offered. */
export function agentHandoffBlockerText(blocker: AgentHandoffBlocker): string {
  switch (blocker) {
    case 'personal':
      return 'Personal tasks are not handed to the workspace agent. Copy the prompt into any AI tool.'
    case 'done':
      return 'This task is done.'
    case 'blocked':
      return 'Start appears when the tasks this one needs are done.'
    case 'area':
      return 'Start appears on tasks in areas an agent can work in.'
    case 'no_webhook':
      return 'No agent connected. Copy the prompt into any AI tool, or set up agent handoff in Workspace settings → Integrations.'
  }
}

/** Where a workspace admin sets up the agent webhook. */
export const AGENT_HANDOFF_SETUP_PATH = '/workspace?tab=integrations'

/** The handoff button's label: the webhook's own name, unless it kept the default. */
export function agentStartLabel(agentName: string | null | undefined): string {
  const name = (agentName || '').trim()
  return !name || name === 'Agent' ? 'Hand to agent' : `Start in ${name}`
}
