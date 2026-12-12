/**
 * Workspace switches for the Tasks planning tools (Stage 12H, #273): Sort in rounds and the weekly meeting, on unless
 * an owner or admin switched them off (Workspace settings → General → Tasks). Stored in `organization.settings` as
 * `tasksSortEnabled` / `tasksMeetingEnabled`. Off hides the buttons, banner and meeting card; the API and MCP tools
 * keep working.
 */
export type TaskPlanningTools = { sort: boolean; meeting: boolean }

export function taskPlanningTools(settings: unknown): TaskPlanningTools {
  const value = settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : {}
  return { sort: value.tasksSortEnabled !== false, meeting: value.tasksMeetingEnabled !== false }
}
