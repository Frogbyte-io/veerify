import { runMcpEvents } from '~/server/services/mcp-events/dispatch'
import { defineScheduledTask } from '../registry'

export const MCP_EVENTS_TASK_NAME = 'mcp:events'

/** MCP Events for connected apps (ChatGPT dots): queue new events and deliver them, every minute. */
export const mcpEventsTask = defineScheduledTask(MCP_EVENTS_TASK_NAME, '* * * * *', () => runMcpEvents())
