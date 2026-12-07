import { describe, expect, it } from 'vitest'

import { acceptSetup, confirmPendingInstall } from '../server/services/github/installations'
import {
  decodeInstallState,
  encodeInstallState,
  INSTALL_STATE_TTL_MS,
  newInstallState,
  nonceMatches,
} from '../server/services/github/install-state'

const now = Date.UTC(2026, 11, 7, 12, 0, 0)
const state = newInstallState({ userId: 'user_1', organizationId: 'org_1' }, now)

describe('install state cookie', () => {
  it('round-trips and expires after 15 minutes', () => {
    const value = encodeInstallState(state)
    expect(decodeInstallState(value, now)).toEqual(state)
    expect(decodeInstallState(value, now + INSTALL_STATE_TTL_MS)).toBeNull()
  })

  it('refuses a tampered payload or signature, and junk', () => {
    const value = encodeInstallState(state)
    const [payload, signature] = value.split('.')
    const forged = Buffer.from(JSON.stringify({ ...state, organizationId: 'org_2' })).toString('base64url')
    expect(decodeInstallState(`${forged}.${signature}`, now)).toBeNull()
    expect(decodeInstallState(`${payload}.${signature.slice(0, -2)}xx`, now)).toBeNull()
    expect(decodeInstallState(`${payload}.${signature}.x`, now)).toBeNull()
    expect(decodeInstallState('', now)).toBeNull()
    expect(decodeInstallState('abc', now)).toBeNull()
  })

  it('uses a fresh nonce each time and compares it exactly', () => {
    const other = newInstallState({ userId: 'user_1', organizationId: 'org_1' }, now)
    expect(other.nonce).not.toBe(state.nonce)
    expect(nonceMatches(state, state.nonce)).toBe(true)
    expect(nonceMatches(state, other.nonce)).toBe(false)
    expect(nonceMatches(state, undefined)).toBe(false)
  })
})

describe('acceptSetup (Setup URL)', () => {
  it('keeps the installation id as a candidate and continues to the OAuth check', () => {
    const result = acceptSetup(state, 'user_1', { installation_id: '123', setup_action: 'install', state: state.nonce })
    expect(result).toEqual({ kind: 'authorize', state: { ...state, installationId: 123, stage: 'link' } })
  })

  it('sends a redirect without GitHub state to the confirmation page, never straight on', () => {
    expect(acceptSetup(state, 'user_1', { installation_id: '9', setup_action: 'update' })).toEqual({
      kind: 'confirm',
      state: { ...state, installationId: 9, stage: 'unconfirmed', flowId: expect.any(String) },
    })
    // A forged cross-site navigation swapping in another candidate looks the same: it must be confirmed too.
    expect(acceptSetup(state, 'user_1', { installation_id: '666', setup_action: 'install' }).kind).toBe('confirm')
  })

  it('continues only the unconfirmed candidate the page showed, to a check that does not link', () => {
    const waiting = { ...state, installationId: 9, stage: 'unconfirmed' as const, flowId: 'flow-a' }
    const checking = confirmPendingInstall(waiting, 'user_1', 'flow-a')
    expect(checking).toMatchObject({ installationId: 9, stage: 'checking' })
    // The OAuth state is a new nonce bound to the confirmed candidate.
    expect(checking?.nonce).not.toBe(state.nonce)
    expect(confirmPendingInstall(waiting, 'user_2', 'flow-a')).toBeNull()
    expect(confirmPendingInstall(waiting, 'user_1', 'flow-b')).toBeNull()
    expect(confirmPendingInstall(waiting, 'user_1', undefined)).toBeNull()
    expect(confirmPendingInstall({ ...waiting, stage: 'link' }, 'user_1', 'flow-a')).toBeNull()
    expect(confirmPendingInstall({ ...waiting, stage: 'verified' }, 'user_1', 'flow-a')).toBeNull()
    expect(confirmPendingInstall(state, 'user_1', 'flow-a')).toBeNull()
    expect(confirmPendingInstall(null, 'user_1', 'flow-a')).toBeNull()
  })

  it('gives every swapped-in candidate a new flow id', () => {
    const first = acceptSetup(state, 'user_1', { installation_id: '9' }) as { state: { flowId?: string } }
    const second = acceptSetup(first.state as never, 'user_1', { installation_id: '10' }) as {
      state: { flowId?: string; installationId?: number }
    }
    expect(first.state.flowId).toBeTruthy()
    expect(second.state.flowId).toBeTruthy()
    expect(second.state.flowId).not.toBe(first.state.flowId)
  })

  it('needs the pending install of the same signed-in user and the right state', () => {
    const query = { installation_id: '123', state: state.nonce }
    expect(acceptSetup(null, 'user_1', query)).toEqual({ kind: 'done', outcome: 'expired' })
    expect(acceptSetup(state, null, query)).toEqual({ kind: 'done', outcome: 'expired' })
    expect(acceptSetup(state, 'user_2', query)).toEqual({ kind: 'done', outcome: 'expired' })
    expect(acceptSetup(state, 'user_1', { ...query, state: 'other' })).toEqual({ kind: 'done', outcome: 'expired' })
  })

  it('reports a requested install and a missing or malformed installation id', () => {
    expect(acceptSetup(state, 'user_1', { setup_action: 'request' })).toEqual({ kind: 'done', outcome: 'requested' })
    for (const installation_id of [undefined, '', '0', '-1', '1e3', '12a', '99999999999999999999']) {
      expect(acceptSetup(state, 'user_1', { installation_id })).toEqual({ kind: 'done', outcome: 'cancelled' })
    }
  })
})
