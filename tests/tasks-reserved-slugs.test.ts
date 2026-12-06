import { describe, expect, it, vi } from 'vitest'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))

const { isReservedSlug } = await import('~/server/utils/reserved-slugs')
const { RESERVED_PRODUCT_SLUGS } = await import('~/server/utils/product-rules')

describe('the tasks route', () => {
  it('cannot be taken by a project slug or a product slug', () => {
    expect(isReservedSlug('tasks')).toBe(true)
    expect(isReservedSlug('Tasks')).toBe(true)
    expect(RESERVED_PRODUCT_SLUGS.has('tasks')).toBe(true)
  })
})
