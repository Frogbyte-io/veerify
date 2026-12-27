// Reads what the screen needs from Veerify's API. Only GET requests, with the personal key's own access: the server
// decides what its owner can see. Conversations are read to count them and stay in this process.

const REQUEST_TIMEOUT_MS = 15_000
const TASK_PAGE = 500
const CONVERSATION_PAGE = 100
const MAX_PAGES = 50
const OPEN_STATUSES = 'backlog,todo,in_progress,waiting,review'

/**
 * @param {{ url: string, key: string, fetch?: typeof fetch }} options
 * @returns The input of `summarize`: a section that failed is undefined, with its reason in `errors`.
 */
export async function collect({ url, key, fetch: request = fetch }) {
  const get = async (path, query = {}, headers = {}) => {
    let response
    try {
      response = await request(`${url}${path}?${new URLSearchParams(query)}`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${key}`, ...headers },
        // The key must never follow a redirect to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error(error.name === 'TimeoutError' ? 'timed out' : 'unreachable', { cause: error })
    }
    if (response.status === 401) throw new Error('API key refused')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return (await response.json()).data
  }

  const errors = {}
  const section = async (name, load) => {
    try {
      return await load()
    } catch (error) {
      errors[name] = error.message
      return undefined
    }
  }
  const [tasks, inbox] = await Promise.all([
    section('tasks', () => myOpenTasks(get)),
    section('inbox', () => openConversations(get)),
  ])
  return { tasks, inbox, errors }
}

/** Every open task assigned to the owner, personal ones included, across their workspaces. */
async function myOpenTasks(get) {
  const byId = new Map()
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { tasks, hasMore } = await get('/api/tasks/mine', {
      assignee: 'me',
      status: OPEN_STATUSES,
      limit: String(TASK_PAGE),
      offset: String(page * TASK_PAGE),
    })
    for (const task of tasks) byId.set(task.id, task)
    if (!hasMore) return [...byId.values()]
  }
  throw new Error('too many to count')
}

/**
 * Open and pending conversations of every inbox the owner can work in. Workspace and project are named per request, so
 * the result does not depend on which project the key last had active.
 */
async function openConversations(get) {
  const organizations = await get('/api/organizations/list')
  const projects = await Promise.all(
    organizations.map(async ({ id }) => {
      const list = await get('/api/projects', {}, { 'X-Veerify-Organization': id })
      return list.filter((project) => project.modules.supportEnabled)
    })
  )
  const results = await Promise.all(projects.flat().map((project) => projectConversations(get, project.id)))
  return {
    enabled: results.some((result) => result.inboxes > 0),
    conversations: results.flatMap((result) => result.conversations),
  }
}

async function projectConversations(get, projectId) {
  const conversations = []
  let cursor = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await get(
      '/api/support/conversations/combined',
      { view: 'inbox', limit: String(CONVERSATION_PAGE), ...(cursor ? { cursor } : {}) },
      { 'X-Veerify-Project': projectId }
    )
    conversations.push(...answer.conversations)
    cursor = answer.nextCursor
    if (!cursor) return { inboxes: answer.totalInboxes, conversations }
  }
  // The list is newest first: stopping early would hide the oldest one waiting.
  throw new Error('too many to count')
}
