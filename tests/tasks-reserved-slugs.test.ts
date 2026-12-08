import { describe, expect, it, vi } from 'vitest'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const { isReservedSlug } = await import('~/server/utils/reserved-slugs')
const { RESERVED_PRODUCT_SLUGS, assertProductSlugAllowed } = await import('~/server/utils/product-rules')

describe('the tasks route', () => {
  it('cannot be taken by a project slug or a product slug', () => {
    expect(isReservedSlug('tasks')).toBe(true)
    expect(isReservedSlug('Tasks')).toBe(true)
    expect(RESERVED_PRODUCT_SLUGS.has('tasks')).toBe(true)
    expect(() => assertProductSlugAllowed('tasks')).toThrow(expect.objectContaining({ statusCode: 400 }))
    expect(() => assertProductSlugAllowed('tasks-board')).not.toThrow()
  })
})
