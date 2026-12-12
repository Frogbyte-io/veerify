import { describe, expect, it } from 'vitest'
import {
  agentHandoffBlocker,
  agentHandoffBlockerText,
  agentStartLabel,
  buildAgentPrompt,
  type AgentPromptInput,
} from '~/lib/agent-prompt'
import { buildHandoffPayload } from '~/server/services/agent-handoff'

const base: AgentPromptInput = {
  key: 'ACME-12',
  title: 'Board revision',
  description: 'Update the BOM.',
  url: 'https://app.example.com/tasks/ACME-12?project=p1',
  project: { name: 'Acme' },
  commentsUrl: 'https://app.example.com/api/tasks/projects/p1/ACME-12/comments',
}

describe('buildAgentPrompt', () => {
  it('starts like the handoff prompt always did and ends with how to report back', () => {
    const lines = buildAgentPrompt(base).split('\n')
    expect(lines[0]).toBe('Work on Veerify task ACME-12: Board revision')
    expect(lines[1]).toBe('Project: Acme. Link: https://app.example.com/tasks/ACME-12?project=p1')
    expect(lines.join('\n')).toContain('\nDescription:\nUpdate the BOM.')
    expect(lines.at(-1)).toContain(`POST ${base.commentsUrl}`)
    expect(lines.at(-1)).toContain('Authorization: Bearer vfy_usr_')
  })

  it('prints epic, labels and links only when present', () => {
    const plain = buildAgentPrompt({ ...base, epic: null, labels: [], links: [] })
    expect(plain).not.toMatch(/Epic:|Labels:|Links:/)
    const full = buildAgentPrompt({
      ...base,
      epic: { key: 'ACME-E2', title: 'Rev B' },
      labels: ['firmware', 'hardware'],
      links: [
        { url: 'https://example.com/a', title: 'Spec' },
        { url: 'https://example.com/b', title: null },
      ],
    })
    expect(full).toContain('Project: Acme. Epic: ACME-E2 Rev B. Link:')
    expect(full).toContain('Labels: firmware, hardware')
    expect(full).toContain('\nLinks:\nSpec: https://example.com/a\nhttps://example.com/b')
  })

  it('prints checklist, needs, unlocks and area when a planning stage provides them', () => {
    const text = buildAgentPrompt({
      ...base,
      area: 'Firmware',
      checklist: [
        { text: 'Export BOM', done: true },
        { text: 'Upload files', done: false },
      ],
      needs: [{ key: 'ACME-3', title: 'Schematic', done: true }],
      unlocks: [{ key: 'ACME-20', title: 'EMC test', done: false }],
    })
    expect(text).toContain('Area: Firmware')
    expect(text).toContain('- [x] Export BOM\n- [ ] Upload files')
    expect(text).toContain('Finished before this: ACME-3 Schematic (done)')
    expect(text).toContain('Waiting on this task: ACME-20 EMC test')
  })

  it('says personal for a task without a project and skips an empty description', () => {
    const text = buildAgentPrompt({ ...base, project: null, description: '  ' })
    expect(text.split('\n')[1]).toMatch(/^Personal task\. Link:/)
    expect(text).not.toContain('Description:')
  })
})

describe('handoff payload prompt', () => {
  const task = {
    id: 't1',
    key: 'ACME-12',
    title: 'Board revision',
    description: '',
    status: 'todo',
    priority: 'none',
    dueDate: null,
    url: base.url,
    project: { id: 'p1', name: 'Acme' },
  }
  const common = {
    deliveryId: 'd1',
    task,
    note: 'Keep it short',
    requestedBy: { id: 'u1', name: 'Alex' },
    baseUrl: 'https://app.example.com',
  }

  it('is the shared prompt with the context and the note', () => {
    const payload = buildHandoffPayload({ ...common, context: { labels: ['firmware'] } })
    expect(payload.prompt).toBe(
      buildAgentPrompt({
        ...base,
        description: '',
        labels: ['firmware'],
        note: { text: 'Keep it short', from: 'Alex' },
      })
    )
  })

  it('sends an edited prompt as is, and keeps reportBack', () => {
    const payload = buildHandoffPayload({ ...common, prompt: 'Just do it' })
    expect(payload.prompt).toBe('Just do it')
    expect(payload.reportBack.url).toBe(base.commentsUrl)
  })
})

describe('agentHandoffBlocker', () => {
  const ok = { personal: false, status: 'todo', webhookActive: true }
  it('allows a live project task with an active webhook', () => {
    expect(agentHandoffBlocker(ok)).toBeNull()
    expect(agentHandoffBlocker({ ...ok, readiness: 'ready', agentArea: true })).toBeNull()
  })
  it('names the first reason in order: personal, done, blocked, area, no webhook', () => {
    expect(agentHandoffBlocker({ ...ok, personal: true, status: 'done', webhookActive: false })).toBe('personal')
    expect(agentHandoffBlocker({ ...ok, status: 'done', webhookActive: false })).toBe('done')
    expect(agentHandoffBlocker({ ...ok, readiness: 'blocked', agentArea: false })).toBe('blocked')
    expect(agentHandoffBlocker({ ...ok, agentArea: false, webhookActive: false })).toBe('area')
    expect(agentHandoffBlocker({ ...ok, webhookActive: false })).toBe('no_webhook')
  })
  it('has a line for every reason', () => {
    for (const reason of ['personal', 'done', 'blocked', 'area', 'no_webhook'] as const) {
      expect(agentHandoffBlockerText(reason)).toBeTruthy()
    }
  })
})

describe('agentStartLabel', () => {
  it('uses the webhook name unless it is the default', () => {
    expect(agentStartLabel('T3 Code')).toBe('Start in T3 Code')
    expect(agentStartLabel('Agent')).toBe('Hand to agent')
    expect(agentStartLabel(null)).toBe('Hand to agent')
  })
})
