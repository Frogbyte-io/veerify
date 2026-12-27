#!/usr/bin/env node
// Writes plugin/.trmnlp.yml with made-up tasks and conversations, run through the real summary code, so the local
// preview shows what a device would. Pass a scenario: day (default), clear, partial, unreachable, no-inbox or waiting.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { summarize } from './summary.mjs'

const NOW = Date.parse('2026-11-05T10:21:00Z')
const ago = (hours) => new Date(NOW - hours * 3_600_000).toISOString()

let number = 0
const task = (title, dueDate = null, extra = {}) => ({
  key: `DEMO-${(number += 1)}`,
  title,
  dueDate,
  status: 'todo',
  priority: 'medium',
  readiness: 'ready',
  inboxConversationId: null,
  ...extra,
})
const conversation = (customer, agent = null, assigneeUserId = null) => ({
  createdAt: ago(customer),
  lastCustomerReplyAt: ago(customer),
  lastAgentReplyAt: agent === null ? null : ago(agent),
  assigneeUserId,
})

const tasks = [
  task('Renew the staging certificate', '2026-11-03', { priority: 'high' }),
  task('Send the October invoices', '2026-11-04'),
  task('Write release notes for 2.4', '2026-11-05', { status: 'in_progress' }),
  task('Review the onboarding copy', '2026-11-05'),
  task('Fix the export button on small screens', '2026-11-05'),
  task('Prepare the planning meeting', '2026-11-06'),
  task('Book travel to the conference', '2026-11-09'),
  task('Update the pricing page', '2026-11-09'),
  task('Clean up old feature flags', null, { status: 'in_progress' }),
]
const conversations = [
  conversation(76),
  conversation(20),
  conversation(5, null, 'demo-user'),
  conversation(2),
  conversation(30, 28, 'demo-user'),
  conversation(50, 26, 'demo-user'),
  conversation(90, 70, 'demo-user'),
]

const scenarios = {
  day: { tasks, inbox: { enabled: true, conversations } },
  clear: { tasks: [], inbox: { enabled: true, conversations: [] } },
  partial: { tasks, errors: { inbox: 'HTTP 503' } },
  unreachable: { errors: { tasks: 'unreachable', inbox: 'unreachable' } },
  'no-inbox': { tasks, inbox: { enabled: false, conversations: [] } },
  waiting: null,
}
const scenario = process.argv[2] ?? 'day'
if (!(scenario in scenarios)) throw new Error(`unknown scenario: ${scenario}`)
const input = scenarios[scenario]
const variables = input ? summarize(input, { now: NOW, timeZone: 'Europe/Oslo' }) : {}

const config = `# Local preview only, not uploaded. Written by \`node ../sample.mjs\` with made-up data.
---
watch:
  - .trmnlp.yml
  - src

time_zone: Europe/Oslo

# A private plugin needs no recipe author contact.
ignored_lint_rules:
  - author_contact_method

variables:${input ? '' : ' {}'}
${Object.entries(variables)
  .map(([key, value]) => `  ${key}: ${JSON.stringify(value)}\n`)
  .join('')}`
writeFileSync(fileURLToPath(new URL('./plugin/.trmnlp.yml', import.meta.url)), config)
