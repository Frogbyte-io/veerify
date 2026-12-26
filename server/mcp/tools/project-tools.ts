/**
 * Project tool switches for agents: thin wrappers over `GET`/`PATCH /api/projects/{slug}/tools`. Reading needs
 * project access; switching needs a project admin. PATCH merges, so other tools and settings are never touched.
 */
import { z } from 'zod'
import { MODULE_KEYS } from '~/lib/modules'
import { McpToolError, type McpToolContext, type VeerifyTool } from '../types'
import { defineTool, getData } from './universal'

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

const projectField = z
  .string()
  .trim()
  .regex(SAFE_SEGMENT, 'A project slug: letters, digits, ".", "_" or "-"')
  .refine((value) => value !== '.' && value !== '..', 'A project slug')
  .optional()
  .describe('Project slug; defaults to the active project (see whoami)')

const toolKey = z
  .enum(MODULE_KEYS as [string, ...string[]])
  .describe(
    'feedbackEnabled, roadmapEnabled, changelogEnabled, supportEnabled (Inbox), marketingEnabled, statusEnabled, newsletterEnabled, tasksEnabled or ordersEnabled'
  )

/** `/api/projects/{slug}/tools` for `project`, or for the active project when omitted. */
async function toolsPath(ctx: McpToolContext, project?: string): Promise<string> {
  const slug =
    project ??
    (await getData<{ project?: { slug?: string } }>(ctx, { method: 'GET', path: '/api/projects/active' }))?.project
      ?.slug
  if (!slug || !SAFE_SEGMENT.test(slug)) {
    throw new McpToolError('No active project. Pass `project` (slug) or pick one with set_context.')
  }
  return `/api/projects/${encodeURIComponent(slug)}/tools`
}

export const projectToolTools: VeerifyTool[] = [
  defineTool({
    name: 'list_project_tools',
    title: 'List project tools',
    description:
      "Lists the project's tools (Feedback, Roadmap, Changelog, Inbox, Marketing, Status, Newsletter, Tasks) with `enabled`, whether each has public pages (`publicSite`), the tools it builds on (`requires`, e.g. Roadmap needs Feedback), its settings page and its first setup step. Also `isPublic` (who can see the public pages) and `hasPublicSite`. New projects start with no tools on.",
    inputSchema: { project: projectField },
    annotations: { readOnlyHint: true },
    handler: async (ctx, input) => getData(ctx, { method: 'GET', path: await toolsPath(ctx, input.project) }),
  }),

  defineTool({
    name: 'set_project_tools',
    title: 'Switch project tools on or off',
    description:
      'Switches tools on or off for a project (project admin); tools you do not list keep their state, and no other setting changes. Turning a tool on is safe: suggest the tools it `requires` too (Roadmap shows Feedback items) and tell the user its first setup step. Turning a tool off hides it and its data from everyone (sidebar, public site, API) until it is switched back on; nothing is deleted, but ask the user before switching anything off. `isPublic` decides whether anyone can visit the public pages of Feedback, Roadmap and Changelog and the status page (false: only the team); ask the user before making a project public. Returns the tools after the change.',
    inputSchema: {
      project: projectField,
      enable: z.array(toolKey).max(MODULE_KEYS.length).optional().describe('Tools to switch on'),
      disable: z.array(toolKey).max(MODULE_KEYS.length).optional().describe('Tools to switch off'),
      isPublic: z
        .boolean()
        .optional()
        .describe('Whether anyone can see the public pages (Feedback, Roadmap, Changelog, status page)'),
    },
    handler: async (ctx, input) => {
      const enable = input.enable ?? []
      const disable = input.disable ?? []
      const both = enable.filter((key) => disable.includes(key))
      if (both.length) throw new McpToolError(`A tool cannot be in both enable and disable: ${both.join(', ')}`)
      if (enable.length === 0 && disable.length === 0 && input.isPublic === undefined) {
        throw new McpToolError('Pass `enable`, `disable` or `isPublic`.')
      }
      const tools = Object.fromEntries([...enable.map((k) => [k, true]), ...disable.map((k) => [k, false])])
      return getData(ctx, {
        method: 'PATCH',
        path: await toolsPath(ctx, input.project),
        body: {
          ...(Object.keys(tools).length ? { tools } : {}),
          ...(input.isPublic === undefined ? {} : { isPublic: input.isPublic }),
        },
      })
    },
  }),
]
