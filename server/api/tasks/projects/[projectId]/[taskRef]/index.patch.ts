/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}:
 *   patch:
 *     tags: [Tasks]
 *     summary: Update a task
 *     description: >
 *       Changes any of title, description, type, status, priority or assignees (`assigneeIds` replaces the set; newly
 *       added assignees are notified), the epic (`epicId`), the labels (`labelIds` replaces the set with labels of the project) and the start and due dates (`startDate`, `dueDate`; a
 *       patch with one of them is checked against the stored other). People newly mentioned in the description as
 *       `@[Name](user:<id>)` are notified once. Followers of the task are notified of status and assignee changes.
 *       Moving into Done sets `completedAt`, moving out clears it. To reorder on the board use the move endpoint.
 *       Project tasks: any project member, with the Tasks tool on. With `projectId` = `personal`: the caller's own
 *       personal task (`ME-n`) only, without project membership or the Tasks setting; assignees, epic, labels,
 *       feedback link and new mentions are refused with 400 and nobody is notified. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTask
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *       - in: header
 *         name: X-Veerify-Save-Deadline
 *         schema: { type: integer, description: "The latest moment (ms since epoch, server clock) the client still waits for this save; with X-Veerify-Save-Timeout the earlier one applies" }
 *       - in: header
 *         name: X-Veerify-Save-Timeout
 *         schema: { type: integer, minimum: 1000, maximum: 120000, description: "How long (ms) the client waits for this save. A save that only gets the task's lock after that (minus 2 s) is refused with 409 SAVE_EXPIRED, so a save the client gave up never lands after a newer one" }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             minProperties: 1
 *             properties:
 *               title: { type: string, minLength: 1, maxLength: 300 }
 *               description: { type: string, maxLength: 50000, description: Markdown }
 *               type: { type: string, enum: [bug, story, task] }
 *               status: { type: string, enum: [backlog, todo, in_progress, waiting, review, done] }
 *               waitingReason: { type: string, maxLength: 200, nullable: true, description: "Why it waits (only with status waiting)" }
 *               waitingUntil: { type: string, format: date, nullable: true, description: "Date it comes back to todo by itself (only with status waiting)" }
 *               priority: { type: string, enum: [none, low, medium, high, urgent] }
 *               assigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true }
 *               addAssigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true, description: "Assigns these people on top of the current set (not with assigneeIds), so a concurrent change of other assignees stays" }
 *               removeAssigneeIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true, description: "Unassigns these people from the current set (not with assigneeIds)" }
 *               appendToDescription: { type: string, maxLength: 2000, description: "A line added at the end of the description as it is when the write runs (not with description); 400 when the result would exceed 50000 characters" }
 *               expectAssigned: { type: string, description: "Applies only if this user is assigned now (`none`: only if nobody is); else 409 ASSIGNEES_CHANGED. For moves between assignees decided on what was shown" }
 *               labelIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true, description: "Replaces the task's labels with these labels of its project (activity labels_changed); personal tasks: 400" }
 *               addLabelIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true, description: "Adds these labels to the task's current set (not with labelIds), so concurrent edits of other labels stay" }
 *               removeLabelIds: { type: array, items: { type: string }, maxItems: 20, uniqueItems: true, description: "Removes these labels from the task's current set (not with labelIds)" }
 *               epicId: { type: string, nullable: true, description: "An epic of this project, or null" }
 *               areaId: { type: string, nullable: true, description: "An area of this project, or null to take the epic's area again" }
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
 *     responses:
 *       200: { description: The updated task }
 *       400: { description: "Validation failed, the start date would be after the due date, an assignee or newly mentioned person cannot open the project, or the epic is not in it" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 *       409: { description: "`SAVE_EXPIRED`: the save outlived `X-Veerify-Save-Timeout` and was not applied; `ASSIGNEES_CHANGED`: `expectAssigned` no longer holds" }
 */
import { getTask, updateTask } from '~/server/services/tasks/tasks'
import { saveDeadline } from '~/server/utils/task-save-deadline'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { requireTaskSpace } from '~/server/utils/task-access'
import { updatePersonalTaskSchema, updateTaskSchema } from '~/server/utils/task-input'
import { TASK_STATUS_LABELS } from '~/lib/tasks'
import {
  notifyTaskAssigned,
  notifyTaskFollowers,
  notifyTaskMentioned,
  publishTasksChanged,
} from '~/server/utils/task-realtime'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const notAfter = saveDeadline(event?.node?.req?.headers as Record<string, unknown> | undefined)
  const { session, project, space } = await requireTaskSpace(event)
  const body = await validateBody(event, project ? updateTaskSchema : updatePersonalTaskSchema)
  const existing = await getTask(space, getRouterParam(event, 'taskRef') ?? '')
  if (!existing) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  const { task, addedAssigneeIds, mentionedUserIds, changed } = await updateTask(
    space,
    existing.id,
    session.user.id,
    body,
    ...(notAfter === undefined ? [] : [{ notAfter }])
  )
  await publishTasksChanged(space)
  const actor = { id: session.user.id, name: session.user.name }
  if (project && addedAssigneeIds.length) {
    await notifyTaskAssigned({ task, projectId: project.id, assigneeIds: addedAssigneeIds, actor })
  }
  if (project && mentionedUserIds.length) {
    await notifyTaskMentioned({
      task,
      projectId: project.id,
      userIds: mentionedUserIds,
      actor,
      excerpt: task.description,
    })
  }
  if (project) {
    // Followers hear about it, except people just told more specifically.
    const follow = { task, projectId: project.id, actor, exclude: [...addedAssigneeIds, ...mentionedUserIds] }
    if (changed.status) {
      await notifyTaskFollowers({ ...follow, event: { kind: 'status', statusLabel: TASK_STATUS_LABELS[task.status] } })
    }
    if (changed.assignees) await notifyTaskFollowers({ ...follow, event: { kind: 'assignees' } })
  }
  return createSuccessResponse(task)
})
