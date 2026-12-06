import { describe, expect, it } from 'vitest'
import { getApiOperation, searchApi } from '~/server/mcp/api-search'

/** Against the real generated OpenAPI index: agents can find the workspace membership routes with `search_api`. */
describe('search_api finds workspace membership routes', () => {
  it.each([
    ['invite a member to the workspace', 'createOrganizationInvitation'],
    ['invite member', 'inviteOrganizationMember'],
    ['list workspace members', 'listOrganizationMembers'],
    ['pending invitations', 'listOrganizationInvitations'],
    ['change member role', 'updateOrganizationMemberRole'],
    ['remove member', 'removeOrganizationMember'],
    ['cancel invitation', 'cancelOrganizationInvitation'],
  ])('"%s" → %s', (query, operationId) => {
    const ids = searchApi(query, { limit: 10 }).map((op) => op.operationId)
    expect(ids).toContain(operationId)
  })

  it('documents them for personal API keys', () => {
    for (const id of [
      'createOrganizationInvitation',
      'inviteOrganizationMember',
      'updateOrganizationMemberRole',
      'removeOrganizationMember',
      'cancelOrganizationInvitation',
    ]) {
      const op = getApiOperation(id)
      expect(op, id).not.toBeNull()
      expect(op!.description).toContain('personal API key')
    }
  })
})
