import { describe, expect, it } from 'vitest'
import { parseRepoFullName } from '../server/utils/github'

describe('github utils', () => {
  it('parses repository full name', () => {
    expect(parseRepoFullName('owner/repo')).toEqual({ owner: 'owner', repo: 'repo' })
  })
})
