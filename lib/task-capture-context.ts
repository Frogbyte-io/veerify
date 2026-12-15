/**
 * What quick add (`lib/task-capture.ts`) matches tags against, and how a capture is created. Shared by My focus and
 * the ⌘K / Ctrl+K palette.
 *
 * People and projects come from `GET /api/tasks/list?people=1&limit=1` of the active workspace: every member, and
 * the projects with Tasks on (No project included once it exists; Personal is not a `#` target), plus who is signed
 * in (`/api/auth/session`). The answer is kept for a minute in this tab; a workspace switch forgets it.
 */
import {
  type Capture,
  type CaptureDestination,
  type CapturePerson,
  type CaptureProject,
  captureBody,
  captureDestination,
} from '~/lib/task-capture'
import { PERSONAL_SPACE } from '~/lib/tasks'

export type CaptureContext = {
  organizationId: string | null
  /** The signed-in user (`@me`; a task tagged only to them stays Personal). */
  meId: string | null
  people: CapturePerson[]
  projects: CaptureProject[]
}

export type CaptureFetch = (
  url: string,
  options?: { method?: string; body?: unknown; query?: Record<string, string> }
) => Promise<unknown>

type Row = Record<string, unknown>

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((row): row is Row => Boolean(row) && typeof row === 'object') : []
}

/** `response.data` of an API answer (`{ data }`), as a record. */
function dataOf(response: unknown): Row {
  const data = (response as { data?: unknown } | null)?.data
  return data && typeof data === 'object' ? (data as Row) : {}
}

const FRESH_MS = 60_000
let cached: { at: number; context: CaptureContext } | null = null
let pending: Promise<CaptureContext> | null = null
/** Bumped by `forgetCaptureContext`: an answer asked for before a workspace switch is not used. */
let generation = 0

/** The list answer as capture context (pure, for tests). */
export function captureContextFrom(data: unknown, meId: string | null = null): CaptureContext {
  const record = data && typeof data === 'object' ? (data as Row) : {}
  return {
    organizationId: typeof record.organizationId === 'string' ? record.organizationId : null,
    meId,
    people: rows(record.people)
      .filter((person) => typeof person.id === 'string' && typeof person.name === 'string')
      .map((person) => ({
        userId: person.id as string,
        name: person.name as string,
        image: typeof person.image === 'string' ? person.image : null,
      })),
    projects: rows(record.projects)
      .filter((project) => typeof project.id === 'string' && typeof project.name === 'string')
      .filter((project) => !project.isPersonal && project.id !== PERSONAL_SPACE)
      .map((project) => ({
        id: project.id as string,
        name: project.name as string,
        key: typeof project.key === 'string' ? project.key : null,
        isWorkspace: Boolean(project.isWorkspace),
      })),
  }
}

export async function loadCaptureContext(
  fetcher: CaptureFetch,
  options: { force?: boolean } = {}
): Promise<CaptureContext> {
  if (!options.force && cached && Date.now() - cached.at < FRESH_MS) return cached.context
  if (pending) return pending
  const asked = generation
  const request: Promise<CaptureContext> = Promise.all([
    fetcher('/api/tasks/list', { query: { people: '1', limit: '1' } }),
    fetcher('/api/auth/session').catch(() => null),
  ])
    .then(([response, session]) => {
      // The workspace changed while this was on its way: ask again.
      if (asked !== generation) return loadCaptureContext(fetcher, { force: true })
      const user = dataOf(session).user as { id?: unknown } | undefined
      const context = captureContextFrom(dataOf(response), typeof user?.id === 'string' ? user.id : null)
      cached = { at: Date.now(), context }
      return context
    })
    .finally(() => {
      if (pending === request) pending = null
    })
  pending = request
  return request
}

/** Forget the cached people and projects (a workspace switch, a new project). */
export function forgetCaptureContext() {
  cached = null
  pending = null
  generation++
}

// Switching workspace or project (or a tool switch) may change both lists.
if (typeof window !== 'undefined') window.addEventListener('veerify:active-project-changed', forgetCaptureContext)

export type CaptureCreated = { key: string; projectId: string; destination: CaptureDestination }

/** Creates the captured task where `captureDestination` puts it (No project is made on first use). */
export async function createCapturedTask(
  fetcher: CaptureFetch,
  capture: Capture,
  context: CaptureContext
): Promise<CaptureCreated> {
  const meId = context.meId
  const destination = captureDestination(capture, { meId, projects: context.projects })
  let projectId: string
  if (destination.kind === 'personal') projectId = PERSONAL_SPACE
  else if (destination.kind === 'project') projectId = destination.projectId
  else if (destination.projectId) projectId = destination.projectId
  else {
    if (!context.organizationId) throw new Error('No workspace to add the task to')
    const created = await fetcher('/api/tasks/workspace-project', {
      method: 'POST',
      body: { organizationId: context.organizationId },
    })
    const id = dataOf(created).id
    if (typeof id !== 'string') throw new Error('Could not create No project')
    projectId = id
    forgetCaptureContext()
  }
  const response = await fetcher(`/api/tasks/projects/${encodeURIComponent(projectId)}`, {
    method: 'POST',
    body: captureBody(capture, destination),
  })
  const key = dataOf(response).key
  return { key: typeof key === 'string' ? key : '', projectId, destination }
}

/** Where the task went, for the toast: `Personal`, `No project` or the project's name. */
export function destinationLabel(destination: CaptureDestination, context: CaptureContext): string {
  if (destination.kind === 'personal') return 'Personal'
  if (destination.kind === 'project') return destination.name
  return context.projects.find((project) => project.isWorkspace)?.name || 'No project'
}
