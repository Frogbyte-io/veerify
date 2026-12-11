import type { ActiveProjectContext, ScopeProject } from '~/lib/active-project'
import { isAllProjects } from '~/lib/project-scope'

/**
 * Record search in the command palette (#125, phase 2): tasks, feedback posts, Inbox conversations and contacts of the
 * projects in scope (the active project, or every project in All projects). Each kind is read through its own list
 * endpoint with its own `search` / `q`, so every access rule stays the one that endpoint already applies (Tasks on,
 * project access, the inboxes the caller can work in). Nothing new is exposed.
 */

/** Characters typed before anything is searched. */
export const SEARCH_MIN_LENGTH = 2
/** Results per kind. */
export const SEARCH_LIMIT = 5
/** Projects whose contacts are searched (one request each). */
export const CONTACT_PROJECTS_MAX = 3
/** Longest `q` `/api/tasks/list` accepts. */
export const TASK_QUERY_MAX_LENGTH = 100
/** Wait after the last keystroke. */
export const SEARCH_DEBOUNCE_MS = 250

export type SearchKind = 'tasks' | 'feedback' | 'conversations' | 'contacts'

export const SEARCH_GROUPS: readonly { id: SearchKind; label: string }[] = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'feedback', label: 'Feedback' },
  { id: 'conversations', label: 'Inbox' },
  { id: 'contacts', label: 'Contacts' },
]

export interface SearchResult {
  /** Unique in the palette. */
  id: string
  kind: SearchKind
  title: string
  /** A second line: key, project, inbox or email. */
  detail: string
  icon: string
  to: string
}

export type SearchFetch = (url: string, options: { query: Record<string, string | number> }) => Promise<unknown>

/** Longest query searched. */
export const SEARCH_MAX_LENGTH = 200

/**
 * The first `max` UTF-16 units of `text`, never ending in half a surrogate pair (an emoji cut in two makes the URL
 * encoder throw).
 */
export function truncateQuery(text: string, max: number): string {
  if (text.length <= max) return text
  const code = text.charCodeAt(max - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}

export function searchableQuery(raw: string): string | null {
  const query = raw.trim()
  return query.length >= SEARCH_MIN_LENGTH ? truncateQuery(query, SEARCH_MAX_LENGTH) : null
}

/** The projects in scope and what each kind may search there. */
export function searchScope(context: ActiveProjectContext | null | undefined, tasksAnywhere: boolean) {
  const all = Boolean(context && isAllProjects(context))
  const projects: Pick<ScopeProject, 'id' | 'name' | 'modules'>[] = all
    ? (context?.projects ?? [])
    : context?.project
      ? [
          {
            id: context.project.id,
            name: context.project.name,
            modules: ((context.projects ?? []).find((item) => item.id === context.project.id)?.modules ??
              context.modules ??
              {}) as ScopeProject['modules'],
          },
        ]
      : []
  const on = (key: 'feedbackEnabled' | 'supportEnabled') => projects.filter((item) => item.modules?.[key])
  const active = all ? null : (projects[0] ?? null)
  return {
    all,
    activeProjectId: active?.id ?? null,
    tasks: tasksAnywhere,
    // One project with Tasks off: only the caller's personal tasks (the project itself would be refused).
    tasksProject: all ? null : active?.modules?.tasksEnabled ? active.id : 'personal',
    feedbackProjects: on('feedbackEnabled'),
    inboxProjects: on('supportEnabled'),
    projectName: new Map(projects.map((item) => [item.id, item.name])),
  }
}

type Scope = ReturnType<typeof searchScope>

function data<T>(response: unknown): T | undefined {
  return (response as { data?: T } | undefined)?.data
}

async function searchTasks(fetcher: SearchFetch, query: string, scope: Scope): Promise<SearchResult[]> {
  const response = await fetcher('/api/tasks/list', {
    query: {
      q: truncateQuery(query, TASK_QUERY_MAX_LENGTH),
      status: 'any',
      limit: SEARCH_LIMIT,
      ...(scope.tasksProject ? { project: scope.tasksProject } : {}),
    },
  })
  const tasks =
    data<{ tasks?: { id: string; key: string; title: string; projectId: string | null }[] }>(response)?.tasks ?? []
  return tasks.slice(0, SEARCH_LIMIT).map((task) => ({
    id: `search:task:${task.id}`,
    kind: 'tasks',
    title: task.title,
    detail: task.projectId
      ? `${task.key} · ${scope.projectName.get(task.projectId) ?? ''}`.replace(/ · $/, '')
      : task.key,
    icon: 'lucide:square-check-big',
    to: `/tasks/${encodeURIComponent(task.key)}${task.projectId ? `?project=${encodeURIComponent(task.projectId)}` : ''}`,
  }))
}

async function searchFeedback(fetcher: SearchFetch, query: string, scope: Scope): Promise<SearchResult[]> {
  if (!scope.feedbackProjects.length) return []
  const response = await fetcher('/api/feedback', {
    query: {
      projectIds: scope.feedbackProjects.map((item) => item.id).join(','),
      search: query,
      limit: SEARCH_LIMIT,
      sortBy: 'updatedAt',
    },
  })
  const items = data<{ items?: { id: string; title: string; projectId: string }[] }>(response)?.items ?? []
  return items.slice(0, SEARCH_LIMIT).map((item) => ({
    id: `search:feedback:${item.id}`,
    kind: 'feedback',
    title: item.title,
    detail: scope.projectName.get(item.projectId) ?? 'Feedback',
    icon: 'lucide:message-square',
    to: `/feedback/${encodeURIComponent(item.id)}`,
  }))
}

async function searchConversations(fetcher: SearchFetch, query: string, scope: Scope): Promise<SearchResult[]> {
  if (!scope.inboxProjects.length) return []
  const response = await fetcher('/api/support/conversations/combined', {
    query: { search: query, view: 'all', limit: SEARCH_LIMIT },
  })
  const rows =
    data<{
      conversations?: {
        id: string
        inboxId: string
        subject?: string | null
        displayId?: number | null
        inbox?: { name: string } | null
      }[]
    }>(response)?.conversations ?? []
  return rows.slice(0, SEARCH_LIMIT).map((row) => ({
    id: `search:conversation:${row.id}`,
    kind: 'conversations',
    title: row.subject?.trim() || `Conversation #${row.displayId ?? ''}`.trim(),
    detail: [row.displayId ? `#${row.displayId}` : '', row.inbox?.name ?? ''].filter(Boolean).join(' · '),
    icon: 'lucide:inbox',
    to: `/inbox?inboxId=${encodeURIComponent(row.inboxId)}&conversationId=${encodeURIComponent(row.id)}`,
  }))
}

async function searchContacts(fetcher: SearchFetch, query: string, scope: Scope): Promise<SearchResult[]> {
  const projects = scope.inboxProjects.slice(0, CONTACT_PROJECTS_MAX)
  const pages = await Promise.all(
    projects.map((item) =>
      fetcher('/api/support/contacts', { query: { projectId: item.id, search: query, limit: SEARCH_LIMIT } }).then(
        (response) =>
          (
            data<{ contacts?: { id: string; name?: string | null; email?: string | null }[] }>(response)?.contacts ?? []
          ).map((row) => ({ row, projectName: item.name }))
      )
    )
  )
  return pages
    .flat()
    .slice(0, SEARCH_LIMIT)
    .map(({ row, projectName }) => ({
      id: `search:contact:${row.id}`,
      kind: 'contacts',
      title: row.name?.trim() || row.email || 'Contact',
      detail: [row.name?.trim() ? row.email : '', scope.all ? projectName : ''].filter(Boolean).join(' · '),
      icon: 'lucide:contact',
      to: `/inbox/contacts/${encodeURIComponent(row.id)}`,
    }))
}

/**
 * Searches every kind the scope allows, in parallel. A kind that fails (off, no access, offline) is left out and
 * named in `failed`; the others still show. `contactProjectsSkipped` counts the Inbox projects past the contact cap.
 */
export async function searchRecords(
  fetcher: SearchFetch,
  query: string,
  scope: Scope
): Promise<{ results: SearchResult[]; failed: SearchKind[]; contactProjectsSkipped: number }> {
  const runs: [SearchKind, () => Promise<SearchResult[]>][] = [
    ['tasks', () => (scope.tasks ? searchTasks(fetcher, query, scope) : Promise.resolve([]))],
    ['feedback', () => searchFeedback(fetcher, query, scope)],
    ['conversations', () => searchConversations(fetcher, query, scope)],
    ['contacts', () => searchContacts(fetcher, query, scope)],
  ]
  const settled = await Promise.allSettled(runs.map(([, run]) => run()))
  const results: SearchResult[] = []
  const failed: SearchKind[] = []
  settled.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') results.push(...outcome.value)
    else failed.push(runs[index]![0])
  })
  return { results, failed, contactProjectsSkipped: contactProjectsSkipped(scope) }
}

/** Projects with Inbox on whose contacts were not searched (over `CONTACT_PROJECTS_MAX`). */
export function contactProjectsSkipped(scope: Pick<Scope, 'inboxProjects'>): number {
  return Math.max(0, scope.inboxProjects.length - CONTACT_PROJECTS_MAX)
}
