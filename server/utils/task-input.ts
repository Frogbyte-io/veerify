import { z } from 'zod'
import { TASK_PRIORITIES, TASK_STATUSES, TASK_TYPES } from '~/lib/tasks'

const assigneeIds = z
  .array(z.string().min(1))
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'Assignees must be unique')

const taskFields = {
  title: z.string().trim().min(1, 'Title is required').max(300, 'Title must be 300 characters or fewer'),
  description: z.string().max(50000, 'Description must be 50000 characters or fewer'),
  type: z.enum(TASK_TYPES),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  assigneeIds,
}

export const createTaskSchema = z.object({
  title: taskFields.title,
  description: taskFields.description.optional(),
  type: taskFields.type.optional(),
  status: taskFields.status.optional(),
  priority: taskFields.priority.optional(),
  assigneeIds: taskFields.assigneeIds.optional(),
})

export const updateTaskSchema = createTaskSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

export const moveTaskSchema = z.object({
  status: z.enum(TASK_STATUSES),
  beforeId: z.string().min(1).nullable().optional(),
  afterId: z.string().min(1).nullable().optional(),
})

export const listTasksQuerySchema = z.object({
  status: z
    .string()
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.enum(TASK_STATUSES)))
    .optional(),
  // A user id, 'me' or 'none'
  assignee: z.string().min(1).optional(),
  type: z.enum(TASK_TYPES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  board: z.literal('1').optional(),
})

export const updateTaskSettingsSchema = z
  .object({
    key: z.string().optional(),
    doneRetentionDays: z.number().int().min(1).max(365).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Nothing to update')

export type CreateTaskInput = z.infer<typeof createTaskSchema>
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>
export type MoveTaskInput = z.infer<typeof moveTaskSchema>
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>
export type UpdateTaskSettingsInput = z.infer<typeof updateTaskSettingsSchema>
