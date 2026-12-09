import { mcpEventsTask } from '~/server/services/scheduler/tasks/mcp-events'

export default defineTask({
  meta: {
    name: 'mcp:events',
    description: 'Queue and deliver MCP events to connected apps (ChatGPT dots) that subscribed.',
  },
  async run() {
    const result = await mcpEventsTask.handler()
    return { result }
  },
})
