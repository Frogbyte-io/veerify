import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  agentWebhookUrlProblem,
  buildHandoffPayload,
  signHandoff,
  verifyHandoffSignature,
} from '../server/services/agent-handoff'
import { agentSuggestionReason } from '../server/mcp/connection/tools'

describe('handoff signature', () => {
  const secret = 'whsec_test'
  const body = '{"type":"task.handoff"}'
  const now = 1_800_000_000_000
  const timestamp = String(Math.floor(now / 1000))

  it('is HMAC-SHA256 over "<timestamp>.<body>"', () => {
    const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
    expect(signHandoff(secret, timestamp, body)).toBe(`sha256=${expected}`)
  })

  it('verifies a good signature and refuses tampering, other secrets and stale timestamps', () => {
    const signature = signHandoff(secret, timestamp, body)
    expect(verifyHandoffSignature({ secret, timestamp, body, signature, now })).toBe(true)
    expect(verifyHandoffSignature({ secret, timestamp, body: `${body} `, signature, now })).toBe(false)
    expect(verifyHandoffSignature({ secret: 'other', timestamp, body, signature, now })).toBe(false)
    expect(verifyHandoffSignature({ secret, timestamp, body, signature, now: now + 301_000 })).toBe(false)
    expect(verifyHandoffSignature({ secret, timestamp: 'x', body, signature, now })).toBe(false)
  })
})

describe('handoff payload', () => {
  it('carries the task, a ready-made prompt and how to report back, but no credential', () => {
    const payload = buildHandoffPayload({
      deliveryId: 'd1',
      task: {
        id: 't1',
        key: 'VEER-7',
        title: 'Research pricing pages',
        description: 'Compare three',
        status: 'todo',
        priority: 'none',
        dueDate: null,
        url: 'https://v.example/tasks/VEER-7',
        project: { id: 'p1', name: 'Veerify' },
      },
      note: 'Short summary please',
      requestedBy: { id: 'u1', name: 'Ada' },
      baseUrl: 'https://v.example',
    })
    expect(payload.type).toBe('task.handoff')
    expect(payload.reportBack.url).toBe('https://v.example/api/tasks/projects/p1/VEER-7/comments')
    expect(payload.prompt).toContain('VEER-7')
    expect(payload.prompt).toContain('Short summary please')
    expect(JSON.stringify(payload)).not.toMatch(/vfy_usr_[A-Za-z0-9]{10}/)
  })
})

describe('webhook URL rules', () => {
  const saved = process.env.AGENT_WEBHOOK_ALLOW_PRIVATE
  afterEach(() => {
    if (saved === undefined) delete process.env.AGENT_WEBHOOK_ALLOW_PRIVATE
    else process.env.AGENT_WEBHOOK_ALLOW_PRIVATE = saved
  })

  it('needs https unless private targets are allowed', () => {
    process.env.AGENT_WEBHOOK_ALLOW_PRIVATE = ''
    expect(agentWebhookUrlProblem('https://agent.example/hook')).toBeNull()
    expect(agentWebhookUrlProblem('http://agent.example/hook')).toMatch(/https/)
    expect(agentWebhookUrlProblem('https://u:p@agent.example/hook')).toMatch(/password/)
    expect(agentWebhookUrlProblem('not a url')).not.toBeNull()
    process.env.AGENT_WEBHOOK_ALLOW_PRIVATE = 'true'
    expect(agentWebhookUrlProblem('http://10.0.0.5:3773/hook')).toBeNull()
  })
})

describe('agent suggestions', () => {
  it('explains labelled and research/writing tasks, and skips the rest', () => {
    expect(agentSuggestionReason({ title: 'Fix login', labels: [{ name: 'Agent' }] })).toBe('Labelled "Agent"')
    expect(agentSuggestionReason({ title: 'Research competitors', labels: [] })).toMatch(/^A research task/)
    expect(agentSuggestionReason({ title: 'Summarise feedback from May', labels: [] })).toMatch(/summarise/)
    expect(agentSuggestionReason({ title: 'Call the bank', labels: [{ name: 'finance' }] })).toBeNull()
  })
})
