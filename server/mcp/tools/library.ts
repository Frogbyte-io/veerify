/**
 * Task library tools (Stage 12F): thin wrappers over `/api/tasks/library` and
 * `/api/tasks/projects/{projectId}/from-library`, in the active workspace. `call_api` reaches the other library
 * routes (edit blueprints and kits, save a task to the library).
 */
import { z } from 'zod'
import { McpToolError, type McpToolContext, type VeerifyTool } from '../types'
import { defineTool, getData } from './universal'

type ProjectEntry = { id: string; slug: string; name: string }

/** The project id of `ref` (id or slug) in the active workspace, or the active project when omitted. */
async function resolveProjectId(ctx: McpToolContext, ref?: string): Promise<string> {
  if (!ref) {
    const data = await getData<{ project?: { id?: string } }>(ctx, { method: 'GET', path: '/api/projects/active' })
    if (!data?.project?.id) throw new McpToolError('No active project. Pass `project` (id or slug).')
    return data.project.id
  }
  const projects = await getData<ProjectEntry[]>(ctx, { method: 'GET', path: '/api/projects' })
  const needle = ref.trim().toLowerCase()
  const match = projects.find((p) => p.id === ref.trim()) ?? projects.find((p) => p.slug.toLowerCase() === needle)
  if (!match) throw new McpToolError(`Project "${ref}" not found in the active workspace. Use list_projects.`)
  return match.id
}

type LibraryData = {
  blueprints: {
    id: string
    title: string
    type: string
    priority: string
    checklist: string[]
    links: { url: string; title: string | null }[]
    kitIds: string[]
    variables: string[]
  }[]
  kits: { id: string; name: string; description: string; blueprintIds: string[] }[]
}

export const libraryTools: VeerifyTool[] = [
  defineTool({
    name: 'library_list',
    title: 'List the task library',
    description:
      "Lists the active workspace's task library: kits (name, description, blueprint ids in order) and blueprints (title, type, priority, checklist, links, kits, and the variables {product} {rev} {folder} they use). Use it before library_add_tasks.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
    handler: async (ctx) => {
      const data = await getData<LibraryData>(ctx, { method: 'GET', path: '/api/tasks/library' })
      return {
        kits: data.kits.map((kit) => ({
          id: kit.id,
          name: kit.name,
          description: kit.description,
          blueprintIds: kit.blueprintIds,
        })),
        blueprints: data.blueprints.map((blueprint) => ({
          id: blueprint.id,
          title: blueprint.title,
          type: blueprint.type,
          priority: blueprint.priority,
          checklist: blueprint.checklist,
          links: blueprint.links,
          kitIds: blueprint.kitIds,
          variables: blueprint.variables,
        })),
      }
    },
  }),

  defineTool({
    name: 'library_add_tasks',
    title: 'Add tasks from the task library',
    description:
      "Creates tasks from the task library in a project (id or slug; default the active project), optionally in an epic (epicId). Pass kitId for a kit's tasks in kit order (all of them, or the blueprintIds you list), or blueprintIds alone (in that order). Fill every variable the blueprints use ({product}, {rev}, {folder}: see library_list). With an epic, blueprints it already has are skipped unless skipExisting is false. Returns the created task keys and the skipped ones.",
    inputSchema: {
      project: z.string().trim().min(1).optional().describe('Project id or slug; defaults to the active project'),
      kitId: z.string().trim().min(1).optional(),
      blueprintIds: z.array(z.string().trim().min(1)).max(50).optional(),
      epicId: z.string().trim().min(1).optional().describe('An epic id of the project (see call_api GET …/epics)'),
      status: z.enum(['backlog', 'todo', 'in_progress', 'review', 'done']).optional().describe('Default todo'),
      variables: z
        .object({
          product: z.string().max(200).optional(),
          rev: z.string().max(200).optional(),
          folder: z.string().max(200).optional(),
        })
        .optional(),
      skipExisting: z.boolean().optional(),
    },
    refine: {
      check: (input) => Boolean(input.kitId || input.blueprintIds?.length),
      message: 'Pass kitId or blueprintIds',
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    handler: async (ctx, input) => {
      const projectId = await resolveProjectId(ctx, input.project)
      const body = {
        kitId: input.kitId,
        blueprintIds: input.blueprintIds,
        epicId: input.epicId,
        status: input.status,
        variables: input.variables,
        skipExisting: input.skipExisting,
      }
      const data = await getData<{
        created: { key: string; title: string; status: string }[]
        skipped: { blueprintId: string; key: string }[]
      }>(ctx, {
        method: 'POST',
        path: `/api/tasks/projects/${encodeURIComponent(projectId)}/from-library`,
        body,
      })
      return {
        created: data.created.map((task) => ({ key: task.key, title: task.title, status: task.status })),
        skipped: data.skipped,
      }
    },
  }),
]
