/** Request bodies of the task library routes (Stage 12F, `lib/task-library.ts`). */
import { z } from 'zod'
import { AREA_NAME_MAX, normalizeAreaName } from '~/lib/task-areas'
import { normalizeChecklistText, TASK_CHECKLIST_MAX, TASK_CHECKLIST_TEXT_MAX } from '~/lib/task-checklist'
import {
  LIBRARY_ADD_MAX,
  LIBRARY_KIT_DESCRIPTION_MAX,
  LIBRARY_KIT_ITEMS_MAX,
  LIBRARY_KIT_NAME_MAX,
  LIBRARY_LINKS_MAX,
  LIBRARY_VARIABLE_VALUE_MAX,
} from '~/lib/task-library'
import {
  TASK_DESCRIPTION_MAX,
  TASK_DESCRIPTION_TOO_LONG,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
} from '~/lib/tasks'

const id = z.string().trim().min(1).max(100)
const uniqueIds = (max: number, what: string) =>
  z
    .array(id)
    .max(max, `Up to ${max} ${what}`)
    .refine((ids) => new Set(ids).size === ids.length, `${what[0]!.toUpperCase()}${what.slice(1)} must be unique`)

const checklistText = z
  .string()
  .transform(normalizeChecklistText)
  .pipe(z.string().min(1, 'A checklist item needs text').max(TASK_CHECKLIST_TEXT_MAX))

const link = z.object({
  // A template: may hold `{folder}` etc., so it is checked as a URL only once filled.
  url: z
    .string()
    .trim()
    .min(1, 'A link needs a URL or path')
    .max(2000, 'URL must be 2000 characters or fewer')
    .refine((value) => !/\s/.test(value), 'A link cannot contain spaces'),
  title: z
    .string()
    .trim()
    .max(200, 'Title must be 200 characters or fewer')
    .nullable()
    .optional()
    .transform((value) => value || null),
})

const blueprintObject = z.object({
  organizationId: id.optional(),
  title: z.string().trim().min(1, 'Title is required').max(300, 'Title must be 300 characters or fewer'),
  description: z.string().max(TASK_DESCRIPTION_MAX, TASK_DESCRIPTION_TOO_LONG).optional(),
  type: z.enum(TASK_TYPES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  checklist: z
    .array(checklistText)
    .max(TASK_CHECKLIST_MAX, `A checklist holds up to ${TASK_CHECKLIST_MAX} items`)
    .optional(),
  links: z.array(link).max(LIBRARY_LINKS_MAX, `Up to ${LIBRARY_LINKS_MAX} links`).optional(),
  // The area its tasks get, by name (matched to the project's areas ignoring case); empty or null for none.
  areaName: z
    .string()
    .trim()
    .max(AREA_NAME_MAX, `Area names have up to ${AREA_NAME_MAX} characters`)
    .nullable()
    .transform((value) => normalizeAreaName(value ?? '') || null)
    .optional(),
})

export const createBlueprintSchema = blueprintObject.extend({
  // Appends the new blueprint to these kits.
  kitIds: uniqueIds(LIBRARY_KIT_ITEMS_MAX, 'kits').optional(),
})

export const updateBlueprintSchema = blueprintObject
  .partial()
  .refine((value) => Object.keys(value).some((key) => key !== 'organizationId'), 'Nothing to update')

export const moveLibraryItemSchema = z.object({
  organizationId: id.optional(),
  // The item to place this one after; null = first.
  afterId: id.nullable(),
})

const kitName = z.string().trim().min(1, 'Name is required').max(LIBRARY_KIT_NAME_MAX)
const kitDescription = z.string().trim().max(LIBRARY_KIT_DESCRIPTION_MAX)

export const createKitSchema = z.object({
  organizationId: id.optional(),
  name: kitName,
  description: kitDescription.optional(),
  blueprintIds: uniqueIds(LIBRARY_KIT_ITEMS_MAX, 'blueprints').optional(),
})

export const updateKitSchema = z
  .object({
    organizationId: id.optional(),
    name: kitName.optional(),
    description: kitDescription.optional(),
    // Replaces the kit's blueprints and their order.
    blueprintIds: uniqueIds(LIBRARY_KIT_ITEMS_MAX, 'blueprints').optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== 'organizationId'), 'Nothing to update')

/** A body that may be left out (`{}`). */
export const workspaceBodySchema = z.object({ organizationId: id.optional() }).default({})

const variableValue = z.string().trim().max(LIBRARY_VARIABLE_VALUE_MAX).optional()

export const addFromLibrarySchema = z
  .object({
    // The tasks to add, in order (with `kitId`: the kit's order). Without blueprintIds, the whole kit.
    blueprintIds: uniqueIds(LIBRARY_ADD_MAX, 'blueprints').optional(),
    kitId: id.optional(),
    epicId: id.nullable().optional(),
    status: z.enum(TASK_STATUSES).optional(),
    variables: z.object({ product: variableValue, rev: variableValue, folder: variableValue }).strict().optional(),
    // Skip blueprints the epic already has a task of (default true).
    skipExisting: z.boolean().optional(),
  })
  .refine((value) => value.kitId || value.blueprintIds?.length, {
    message: 'Pick a kit or at least one blueprint',
    path: ['blueprintIds'],
  })

export const saveToLibrarySchema = z
  .object({
    // For a personal task: the workspace whose library it goes to (default: the active one).
    organizationId: id.optional(),
    kitId: id.optional(),
  })
  .default({})

export type CreateBlueprintInput = z.infer<typeof createBlueprintSchema>
export type UpdateBlueprintInput = z.infer<typeof updateBlueprintSchema>
export type CreateKitInput = z.infer<typeof createKitSchema>
export type UpdateKitInput = z.infer<typeof updateKitSchema>
export type AddFromLibraryInput = z.infer<typeof addFromLibrarySchema>
