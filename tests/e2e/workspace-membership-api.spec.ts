import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginViaProgrammatic, withOriginHeaders } from './helpers/auth'
import { eq } from 'drizzle-orm'
import { db } from './helpers/db'
import { invitation } from '../../server/database/schema/auth'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/**
 * An agent manages workspace membership with a personal API key through `/mcp` → `call_api`: list, invite, cancel,
 * change roles and remove, with the owner protection the browser has. Better-Auth's own organization endpoints stay
 * out of reach of `call_api`.
 */

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const ORG_SLUG = 'preview-org'
const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

test.setTimeout(90_000)

type CallResult = { isError?: boolean; status: number; body: any; text: string }

async function callApi(
  bare: APIRequestContext,
  key: string,
  args: { method: string; path: string; body?: unknown }
): Promise<CallResult> {
  const response = await bare.post('/mcp', {
    headers: { ...MCP_HEADERS, authorization: `Bearer ${key}` },
    data: { jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: 'call_api', arguments: args } },
  })
  expect(response.status()).toBe(200)
  const result = (await response.json()).result as { isError?: boolean; content: Array<{ text: string }> }
  const text = result.content.map((item) => item.text).join('\n')
  let parsed: { status?: number; body?: unknown } = {}
  try {
    parsed = JSON.parse(text)
  } catch {
    // Refusals are plain text.
  }
  return { isError: result.isError, status: parsed.status ?? 0, body: parsed.body, text }
}

test('a personal API key manages workspace members and invitations through MCP', async ({ playwright }) => {
  const cookieContext = await playwright.request.newContext()
  const signupContext = await playwright.request.newContext()
  const bare = await playwright.request.newContext()
  let fixture: WorkspaceMemberFixture | null = null
  let keyId: string | null = null
  let invitationId: string | null = null
  const inviteEmail = `e2e-invite-${Date.now()}@example.com`

  try {
    await loginViaProgrammatic(cookieContext, { email: TEST_EMAIL, password: TEST_PASSWORD })
    const created = await cookieContext.post('/api/user/api-keys', {
      headers: withOriginHeaders('/settings'),
      data: { name: 'Membership e2e' },
    })
    expect(created.status()).toBe(201)
    const { id, key } = (await created.json()).data as { id: string; key: string }
    keyId = id
    fixture = await createWorkspaceMember(signupContext)

    // List members: the seeded owner and the new member.
    const members = await callApi(bare, key, { method: 'GET', path: `/api/orgs/${ORG_SLUG}/members` })
    expect(members.status).toBe(200)
    const rows = members.body.data as Array<{ id: string; userId: string; role: string; email: string }>
    const owner = rows.find((row) => row.email === TEST_EMAIL)!
    expect(owner.role).toBe('owner')
    expect(rows.find((row) => row.id === fixture!.memberId)?.role).toBe('member')

    // Promote to admin, then to owner, then back to member.
    for (const role of ['admin', 'owner', 'member']) {
      const changed = await callApi(bare, key, {
        method: 'PATCH',
        path: `/api/orgs/${ORG_SLUG}/members/${fixture.memberId}`,
        body: { role },
      })
      expect(changed.status, changed.text).toBe(200)
      expect(changed.body.data.role).toBe(role)
    }

    // The only owner cannot step down.
    const lastOwner = await callApi(bare, key, {
      method: 'PATCH',
      path: `/api/orgs/${ORG_SLUG}/members/${owner.id}`,
      body: { role: 'admin' },
    })
    expect(lastOwner.status).toBe(409)
    expect(lastOwner.text).toContain('LAST_OWNER')

    // Invite, see it pending, cancel it.
    const invited = await callApi(bare, key, {
      method: 'POST',
      path: `/api/orgs/${ORG_SLUG}/invitations`,
      body: { email: inviteEmail, role: 'admin' },
    })
    expect(invited.status, invited.text).toBe(201)
    invitationId = invited.body.data.id as string
    expect(invited.body.data).toMatchObject({ email: inviteEmail, role: 'admin', status: 'pending' })

    const duplicate = await callApi(bare, key, {
      method: 'POST',
      path: `/api/orgs/${ORG_SLUG}/invitations`,
      body: { email: inviteEmail },
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.text).toContain('INVITATION_ALREADY_EXISTS')

    const pending = await callApi(bare, key, { method: 'GET', path: `/api/orgs/${ORG_SLUG}/invitations` })
    expect((pending.body.data as Array<{ id: string }>).map((inv) => inv.id)).toContain(invitationId)

    const canceled = await callApi(bare, key, {
      method: 'DELETE',
      path: `/api/orgs/${ORG_SLUG}/invitations/${invitationId}`,
    })
    expect(canceled.status).toBe(200)
    expect(canceled.body.data.status).toBe('canceled')

    // Remove the member.
    const removed = await callApi(bare, key, {
      method: 'DELETE',
      path: `/api/orgs/${ORG_SLUG}/members/${fixture.memberId}`,
    })
    expect(removed.status, removed.text).toBe(200)
    const after = await callApi(bare, key, { method: 'GET', path: `/api/orgs/${ORG_SLUG}/members` })
    expect((after.body.data as Array<{ id: string }>).some((row) => row.id === fixture!.memberId)).toBe(false)

    // Better-Auth's organization endpoints stay refused.
    const viaAuth = await callApi(bare, key, {
      method: 'POST',
      path: '/api/auth/organization/remove-member',
      body: { memberIdOrEmail: owner.id },
    })
    expect(viaAuth.isError).toBe(true)

    // ...and are switched off for browser sessions too, so nothing bypasses the shared rules and lock.
    for (const path of ['update-member-role', 'remove-member', 'cancel-invitation', 'invite-member']) {
      const direct = await cookieContext.post(`/api/auth/organization/${path}`, {
        headers: withOriginHeaders('/workspace'),
        data: {},
      })
      expect(direct.status(), path).toBe(404)
    }
  } finally {
    if (invitationId) await db.delete(invitation).where(eq(invitation.id, invitationId))
    if (fixture) await cleanupWorkspaceMember(fixture)
    if (keyId) {
      await cookieContext.delete(`/api/user/api-keys/${keyId}`, { headers: withOriginHeaders('/settings') })
    }
    await cookieContext.dispose()
    await signupContext.dispose()
    await bare.dispose()
  }
})
