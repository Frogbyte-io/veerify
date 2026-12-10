import { createCronHttpHandler } from '~/server/services/scheduler'
import { MCP_EVENTS_TASK_NAME } from '~/server/services/scheduler/tasks/mcp-events'

export default createCronHttpHandler(MCP_EVENTS_TASK_NAME)
