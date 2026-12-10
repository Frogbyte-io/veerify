import { describe, expect, it } from 'vitest'
import { isSameLegacyConnection, legacyCreateMayExist } from '~/server/utils/github-integration'

describe('old integration filing (07C2)', () => {
  it('files only while the locked row is still the checked connection', () => {
    const checked = { projectId: 'p1', owner: 'acme', repo: 'web' }
    expect(isSameLegacyConnection({ ...checked }, checked)).toBe(true)
    expect(isSameLegacyConnection({ ...checked, repo: 'other' }, checked)).toBe(false)
    expect(isSameLegacyConnection({ ...checked, owner: 'someone' }, checked)).toBe(false)
    expect(isSameLegacyConnection({ ...checked, projectId: 'p2' }, checked)).toBe(false)
    expect(isSameLegacyConnection(null, checked)).toBe(false)
  })

  it('treats a sent create without an answer, or with a server error, as possibly made', () => {
    expect(legacyCreateMayExist({ sent: false })).toBe(false)
    expect(legacyCreateMayExist({ sent: false, threw: true })).toBe(false)
    expect(legacyCreateMayExist({ sent: true, threw: true })).toBe(true)
    expect(legacyCreateMayExist({ sent: true, status: 502 })).toBe(true)
    expect(legacyCreateMayExist({ sent: true, status: 422 })).toBe(false)
    expect(legacyCreateMayExist({ sent: true, status: 401 })).toBe(false)
  })
})
