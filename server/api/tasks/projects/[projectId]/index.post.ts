/**
 * @openapi
 * /api/tasks/projects/{projectId}:
 *   post:
 *     tags: [Tasks]
 *     summary: Create a task
 *     description: >
 *       Creates a task with the project's next key (e.g. VEER-31) at the bottom of its status column. Assignees must
 *       be able to open the project and are notified, as are people mentioned in the description as
 *       `@[Name](user:<id>)`. Any project member; the Tasks tool must be on. With `projectId` = `personal` it
 *       creates a personal task (`ME-12`) visible only to the caller, without assignees, epic, feedback link or
 *       mentions. `inboxConversationId` links an Inbox conversation the caller can open (403/404 otherwise); a project
 *       task only one of that same project (400 otherwise). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTask
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string, minLength: 1, maxLength: 300 }
 *               description: { type: string, maxLength: 50000, description: Markdown }
 *               type: { type: string, enum: [bug, story, task], default: task }
 *               status: { type: string, enum: [backlog, todo, in_progress, waiting, review, done], default: backlog }
 *               waitingReason: { type: string, maxLength: 200, nullable: true, description: "Why it waits (only with status waiting)" }
 *               waitingUntil: { type: string, format: date, nullable: true, description: "Date it comes back to todo by itself (only with status waiting)" }
 *               priority: { type: string, enum: [none, low, medium, high, urgent], default: none }
 *               assigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *               labelIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true, description: "Labels of this project (activity labels_changed); refused on personal tasks" }
 *               epicId: { type: string, nullable: true, description: "An epic of this project" }
 *               areaId: { type: string, nullable: true, description: "An area of this project; without one the task takes its epic's area" }
 *               startDate: { type: string, format: date, nullable: true, description: "Calendar date YYYY-MM-DD, on or before dueDate; null clears it" }
 *               dueDate: { type: string, format: date, nullable: true, description: "Calendar date YYYY-MM-DD, on or after startDate; null clears it" }
 *               recurrence:
 *                 type: object
 *                 nullable: true
 *                 description: "Repeat rule; when the task is completed the next occurrence is created in Todo with the next due date. Monthly rules counted from the due date keep its day of month (returned as monthDay, clamped in short months; set from the due date, not sent); after-done monthly rules take the completion date's day. null stops repeating."
 *                 required: [freq]
 *                 properties:
 *                   freq: { type: string, enum: [daily, weekly, monthly] }
 *                   interval: { type: integer, minimum: 1, maximum: 99, default: 1 }
 *                   weekdays: { type: array, items: { type: integer, minimum: 0, maximum: 6 }, maxItems: 7, description: "Weekly only: 0 = Sunday ... 6 = Saturday" }
 *                   fromCompletion: { type: boolean, description: "Count from the completion date instead of the due date" }
 *               feedbackId: { type: string, description: "Links the new task to this feedback post of the project" }
 *               inboxConversationId: { type: string, description: "Links the new task to this Inbox conversation, which the caller must be able to open; a project task only to a conversation of the same project" }
 *     responses:
 *       201: { description: Task created }
 *       400: { description: "Validation failed (including a start date after the due date), an assignee or mentioned person cannot open the project, or the epic is not in it" }
 *       401: { description: Not authenticated }
 *       403: { description: No access to this project, or Tasks is off }
 *       404: { description: Project or feedback post not found }
 */
import { createPersonalTask, createTaskDetailed } from '~/server/services/tasks/tasks'
import { createSuccessResponse } from '~/server/utils/response'
import { requireLinkableConversation, requireTaskSpace } from '~/server/utils/task-access'
import { createTaskSchema } from '~/server/utils/task-input'
import { notifyTaskAssigned, notifyTaskMentioned, publishTasksChanged } from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project, space } = await requireTaskSpace(event)
  const body = await validateBody(event, createTaskSchema)
  if (body.inboxConversationId) {
    await requireLinkableConversation(body.inboxConversationId, session.user.id, project?.id ?? null)
  }
  if (!project) {
    const task = await createPersonalTask(session.user.id, body)
    await publishTasksChanged(space)
    setResponseStatus(event, 201)
    return createSuccessResponse(task)
  }
  const { task, mentionedUserIds } = await createTaskDetailed(project, session.user.id, body)
  await publishTasksChanged(project.id)
  const actor = { id: session.user.id, name: session.user.name }
  if (body.assigneeIds?.length) {
    await notifyTaskAssigned({ task, projectId: project.id, assigneeIds: body.assigneeIds, actor })
  }
  if (mentionedUserIds.length) {
    await notifyTaskMentioned({
      task,
      projectId: project.id,
      userIds: mentionedUserIds,
      actor,
      excerpt: task.description,
    })
  }
  setResponseStatus(event, 201)
  return createSuccessResponse(task)
})
