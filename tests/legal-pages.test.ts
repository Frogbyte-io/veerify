import { describe, expect, it, vi } from 'vitest'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))

const { hasLegalPages } = await import('~/lib/legal')
const { isReservedSlug } = await import('~/server/utils/reserved-slugs')
const { RESERVED_PRODUCT_SLUGS } = await import('~/server/utils/product-rules')

describe("Veerify's own legal pages", () => {
  it('exist only on app.veerify.io, never on another install', () => {
    expect(hasLegalPages('app.veerify.io')).toBe(true)
    for (const domain of ['localhost', 'app.example.com', 'veerify.io', 'app.veerify.io.example.com', '', undefined]) {
      expect(hasLegalPages(domain)).toBe(false)
    }
  })

  it('cannot be hidden by a board or product', () => {
    for (const slug of ['privacy', 'terms', 'delete-account']) {
      expect(isReservedSlug(slug)).toBe(true)
      expect(RESERVED_PRODUCT_SLUGS.has(slug)).toBe(true)
    }
  })
})
