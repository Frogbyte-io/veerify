/**
 * Builds the Veerify MCP server for one authenticated principal. The transport (Task 11)
 * creates one per `/mcp` request with an API caller bound to that request's credentials.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { fetchImportFormat, IMPORT_SCHEMA_RESOURCE_URI, importTools } from './tools/imports'
import { libraryTools } from './tools/library'
import { mailTools } from './tools/mail'
import { projectToolTools } from './tools/project-tools'
import { taskTools } from './tools/tasks'
import { universalTools } from './tools/universal'
import { McpToolError, type McpToolContext, type VeerifyTool } from './types'

export const MCP_SERVER_NAME = 'veerify'
export const MCP_SERVER_VERSION = '1.0.0'

export const MCP_INSTRUCTIONS = [
  "Veerify is a feedback, roadmap, changelog, support and marketing platform. This server acts as the owner of the personal API key: every call has exactly that user's permissions.",
  '1. Start with `whoami` to see who you are and which workspace and project are active.',
  '2. Use `list_workspaces` / `list_projects` and pick a workspace and project with `set_context` (ids or slugs). Most API routes work inside the active project.',
  '3. Find operations with `search_api` (keywords or tag; pass `operationId` for parameters and request body), then run them with `call_api` using the concrete path under /api/.',
  'If the MCP connection sends X-Veerify-Organization / X-Veerify-Project headers, those headers fix the workspace/project for every call (`whoami` shows `contextPinned: true`) and `set_context` is unavailable; `list_projects` still accepts another workspace.',
  "Each project has its own tools (Feedback, Roadmap, Changelog, Inbox, Marketing, Status, Newsletter, Tasks, Orders); new projects start with none. See them with `list_project_tools` and switch them with `set_project_tools` (project admin; never PUT /api/projects/{slug} with a partial `settings`, which replaces all settings). A tool's routes answer 403 while it is off. Ask before switching a tool off or making a project public.",
  'To import, call import_get_format, convert the source to that format, create a run, add records in batches of up to 1000, call import_preview and show the user the result, then import_commit.',
  'For project email (custom-domain addresses, catch-alls, forwarding to external mailboxes), use the `mail_*` tools: mail_add_domain, show the user the DNS records, mail_verify_domain once they are published, then show the MX record that appears (warn that it moves all mail for the domain when existingMxHosts is non-empty), then mail_create_address. Ask before deleting or stopping a forward.',
  'For task planning, `list_ready_tasks` lists tasks that can start now (nothing they need is open) and `set_task_dependencies` links tasks ("task needs needs"); run it with dry_run first and show the user the plan. `get_my_focus` shows what the user picked for today and what is suggested to them; `plan_my_day` sets today\'s picks.',
  "To sort a project's new tasks (priority, when to start, who), call `sort_tasks` to list them, then with your `decisions` (or `suggest: true`), show the user the changes and call it again with `apply: true`.",
  'For the task library (kits of common tasks), call library_list, then library_add_tasks with the project, kit, epic and the variables the blueprints use.',
  "To run a project's weekly meeting, call `get_meeting_agenda` with `start: true`, go through stuck, unowned and new tasks with the user, record each decision with `record_meeting_decisions`, and end it with `end: true` to send the recap.",
  'Results are JSON. API failures come back as a tool error whose content is `{ status, body }`, where body is `{ success: false, error: { code, message } }`.',
].join('\n')

function jsonResult(value: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value ?? null) }],
    ...(isError ? { isError: true } : {}),
  }
}

function inputSchemaFor(tool: VeerifyTool) {
  if (!tool.refine) return tool.inputSchema
  const { check, message } = tool.refine
  return z.object(tool.inputSchema).refine(check, { message })
}

export function createVeerifyMcpServer(ctx: McpToolContext): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { instructions: MCP_INSTRUCTIONS, capabilities: { tools: {} } }
  )

  for (const tool of [
    ...universalTools,
    ...importTools,
    ...mailTools,
    ...projectToolTools,
    ...taskTools,
    ...libraryTools,
  ]) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: inputSchemaFor(tool),
        annotations: { title: tool.title, ...tool.annotations },
      },
      async (args: unknown): Promise<CallToolResult> => {
        try {
          return jsonResult(await tool.handler(ctx, (args ?? {}) as Parameters<VeerifyTool['handler']>[1]))
        } catch (error) {
          if (error instanceof McpToolError) return jsonResult(error.payload ?? { error: error.message }, true)
          const message = error instanceof Error ? error.message : String(error)
          return jsonResult({ error: `Tool ${tool.name} failed: ${message}` }, true)
        }
      }
    )
  }

  server.registerResource(
    'import-schema',
    IMPORT_SCHEMA_RESOURCE_URI,
    {
      title: 'Veerify import format',
      description: 'JSON Schema and example for veerify-import/1',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await fetchImportFormat(ctx)) }],
    })
  )

  return server
}
