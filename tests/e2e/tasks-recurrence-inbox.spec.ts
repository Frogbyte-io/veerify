import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { contact, conversation, supportInbox, supportInboxMember } from '../../server/database/schema/support'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import { getActiveProjectViaApi } from './helpers/projects'
import { openThreadDetails } from './helpers/support-details'
import { enableProjectSupport } from './helpers/support-project'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
  openProjectTasks,
} from './helpers/tasks-user'

/**
 * Stage 05B: repeating tasks (the next occurrence on Done), Remind me on the task page, and Create task from an
 * Inbox conversation. One project with Tasks and Support on; the tests run serially.
 */
const RUN = Date.now()
const SLUG = `e2e-tasks-repeat-${RUN}`
const suffix = randomUUID().slice(0, 8)
const inboxId = `e2e-task-inbox-${suffix}`
const membershipId = `e2e-task-inbox-member-${suffix}`
const contactId = `e2e-task-inbox-contact-${suffix}`
const conversationId = `e2e-task-inbox-conversation-${suffix}`
const SUBJECT = `Customer cannot log in ${RUN}`

let projectId = ''

// API reads pass `maxRetries: 1`: Playwright then retries only ECONNRESET, a keep-alive socket the server closed
// just as it was reused under parallel load. Writes never retry.

// The Tasks spec files run in parallel against one dev server, so each step is slower than alone.
test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

// This file's own user and workspace: spec files run in parallel and must not share a user's active workspace.
test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'repeat')
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function tasks(request: APIRequestContext) {
  const response = await request.get(`/api/tasks/projects/${projectId}`, { maxRetries: 1 })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).data as {
    id: string
    key: string
    title: string
    status: string
    dueDate: string | null
    previousTaskId: string | null
    recurrence: { freq: string } | null
    inboxConversationId: string | null
  }[]
}

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, owner)
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E Tasks Repeat ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
    await enableProjectSupport(projectId)
    const userId = (await (await page.request.get('/api/auth/session', { maxRetries: 1 })).json()).data.user
      .id as string
    const now = new Date()
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId,
      name: `Tasks ${suffix}`,
      slug: `tasks-${suffix}`,
      emailAddress: `tasks-${suffix}@example.com`,
      fromName: 'Tasks E2E',
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(supportInboxMember).values({ id: membershipId, inboxId, userId, role: 'agent', createdAt: now })
    await db.insert(contact).values({
      id: contactId,
      projectId,
      name: 'Task Customer',
      email: `task-customer-${suffix}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(conversation).values({
      id: conversationId,
      inboxId,
      projectId,
      contactId,
      displayId: 870000 + (Number.parseInt(suffix, 16) % 10000),
      subject: SUBJECT,
      status: 'open',
      lastActivityAt: now,
      lastCustomerReplyAt: now,
      createdAt: now,
      updatedAt: now,
    })
  } finally {
    await page.close()
  }
})

test.afterAll(async () => {
  // Inbox rows first: a conversation must go before its inbox.
  await db.delete(conversation).where(eq(conversation.id, conversationId))
  await db.delete(contact).where(eq(contact.id, contactId))
  await db.delete(supportInboxMember).where(eq(supportInboxMember.id, membershipId))
  await db.delete(supportInbox).where(eq(supportInbox.id, inboxId))
  if (!owner) return
  // Hard deletes: this file's workspace (projects, tasks) and user (personal tasks too).
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId],
  })
})

test('a weekly task gets its next occurrence when it is done', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles the task page and the board.
  test.slow()
  await login(page)
  const task = await createTask(page.request, { title: `Weekly report ${RUN}`, dueDate: '2026-12-07' })
  await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-repeat-freq')).toBeVisible({ timeout: PAGE_LOAD })

  const saved = () =>
    page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(task.id) && r.ok())
  let patch = saved()
  await page.getByTestId('task-repeat-freq').selectOption('weekly')
  await patch
  await expect(page.getByTestId('task-repeat-summary')).toContainText('Every week')
  patch = saved()
  await page.getByTestId('task-repeat-day-1').click()
  await patch
  await expect(page.getByTestId('task-repeat-summary')).toContainText('Every week on Mon')
  await expect(page.getByTestId('task-activity-recurrence_changed').first()).toBeVisible()

  patch = saved()
  await page.getByTestId('task-status').selectOption('done')
  await patch
  const next = (await tasks(page.request)).find((item) => item.previousTaskId === task.id)
  expect(next).toMatchObject({ title: `Weekly report ${RUN}`, status: 'todo', dueDate: '2026-12-14' })

  await openProjectTasks(page, projectId)
  const card = page.getByTestId(`task-card-${next!.key}`)
  await expect(card).toBeVisible({ timeout: PAGE_LOAD })
  await expect(card.getByTestId('task-card-repeat')).toBeVisible()
  // Moving the done one back and forth creates no second occurrence.
  const reopen = await page.request.patch(`/api/tasks/projects/${projectId}/${task.id}`, { data: { status: 'todo' } })
  expect(reopen.ok()).toBeTruthy()
  const again = await page.request.patch(`/api/tasks/projects/${projectId}/${task.id}`, { data: { status: 'done' } })
  expect(again.ok()).toBeTruthy()
  expect((await tasks(page.request)).filter((item) => item.previousTaskId === task.id)).toHaveLength(1)
})

test('quick-create can make a repeating task', async ({ page }) => {
  await login(page)
  await openProjectTasks(page, projectId)
  await page.getByTestId('tasks-new').click({ timeout: PAGE_LOAD })
  await page.getByTestId('task-create-title').fill(`Daily standup ${RUN}`)
  await page.getByTestId('task-create-repeat').selectOption('daily')
  const posted = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectId}`) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  const created = (await (await posted).json()).data as { key: string; recurrence: unknown }
  expect(created.recurrence).toEqual({
    freq: 'daily',
    interval: 1,
    weekdays: [],
    fromCompletion: false,
    monthDay: null,
  })
  await expect(page.getByTestId(`task-card-${created.key}`).getByTestId('task-card-repeat')).toBeVisible()
})

test('Remind me adds and deletes your own reminders', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Call back ${RUN}` })
  await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-reminder-at')).toBeVisible({ timeout: PAGE_LOAD })
  const when = new Date(Date.now() + 2 * 86_400_000)
  const pad = (value: number) => String(value).padStart(2, '0')
  const local = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T09:30`
  await page.getByTestId('task-reminder-at').fill(local)
  const added = page.waitForResponse((r) => r.url().endsWith('/reminders') && r.request().method() === 'POST')
  await page.getByTestId('task-reminder-add').click()
  expect((await added).status()).toBe(201)

  const listed = (
    await (await page.request.get(`/api/tasks/projects/${projectId}/${task.id}/reminders`, { maxRetries: 1 })).json()
  ).data as { id: string; remindAt: string }[]
  expect(listed).toHaveLength(1)
  expect(new Date(listed[0]!.remindAt).getTime()).toBe(new Date(local).getTime())
  await expect(page.getByTestId(`task-reminder-${listed[0]!.id}`)).toBeVisible()

  await page.getByTestId(`task-reminder-delete-${listed[0]!.id}`).click()
  await expect(page.getByTestId(`task-reminder-${listed[0]!.id}`)).toHaveCount(0)
  // A time in the past is refused.
  const past = await page.request.post(`/api/tasks/projects/${projectId}/${task.id}/reminders`, {
    data: { remindAt: new Date(Date.now() - 60_000).toISOString() },
  })
  expect(past.status()).toBe(400)
})

test('Create task from an Inbox conversation links both ways', async ({ page }) => {
  await login(page)
  // A project label, offered in the dialog as in quick-create (07C follow-up).
  const labelName = `Inbox ${RUN}`
  const madeLabel = await page.request.post(`/api/tasks/projects/${projectId}/labels`, {
    data: { name: labelName, color: '#2563eb' },
  })
  expect(madeLabel.status(), await madeLabel.text()).toBe(201)
  await page.goto(`/inbox?inboxId=${inboxId}&view=all&conversationId=${conversationId}`, {
    waitUntil: 'domcontentloaded',
  })
  await expect(page.getByRole('heading', { name: SUBJECT })).toBeVisible({ timeout: PAGE_LOAD })
  const panel = await openThreadDetails(page)
  await panel.getByTestId('conversation-create-task').click()
  const dialog = page.getByTestId('task-create-dialog')
  await expect(dialog).toBeVisible()
  // The conversation's project, with Personal offered beside it. A project task starts without the subject (its
  // members may not open the inbox); Personal offers it, and switching back clears it again.
  const title = page.getByTestId('task-create-title')
  await expect(page.getByTestId('task-create-destination')).toHaveValue(projectId)
  await expect(title).toHaveValue('')
  await page.getByTestId('task-create-destination').selectOption('personal')
  await expect(title).toHaveValue(SUBJECT)
  await page.getByTestId('task-create-destination').selectOption(projectId)
  await expect(title).toHaveValue('')
  // A title the user typed stays when they switch.
  await title.fill(`Fix the login page ${RUN}`)
  await page.getByTestId('task-create-destination').selectOption('personal')
  await expect(title).toHaveValue(`Fix the login page ${RUN}`)
  await page.getByTestId('task-create-destination').selectOption(projectId)
  await page.getByTestId('task-create-label-picker').click()
  await page.getByTestId(`task-create-label-picker-option-${labelName}`).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('task-create-labels').getByTestId(`task-label-chip-${labelName}`)).toBeVisible()
  const posted = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectId}`) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  const created = (await (await posted).json()).data as {
    key: string
    title: string
    inboxConversationId: string
    labels: { name: string }[]
  }
  expect(created.inboxConversationId).toBe(conversationId)
  expect(created.labels.map((label) => label.name)).toEqual([labelName])
  expect(created.title).toBe(`Fix the login page ${RUN}`)

  const linked = panel.getByTestId(`conversation-linked-task-${created.key}`)
  await expect(linked).toBeVisible()
  await linked.click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${created.key}`))
  const back = page.getByTestId('task-inbox-conversation-link')
  await expect(back).toContainText(SUBJECT, { timeout: PAGE_LOAD })
  await back.click()
  await expect(page).toHaveURL(new RegExp(`conversationId=${conversationId}`))
  await expect(page.getByRole('heading', { name: SUBJECT })).toBeVisible({ timeout: PAGE_LOAD })
})

test("a personal task's link to its conversation opens it while another project is active", async ({ page }) => {
  await login(page)
  // A personal task keeps whatever project is active (a project task's page switches to its own project).
  const created = await page.request.post('/api/tasks/projects/personal', {
    data: { title: `Backlink ${RUN}`, inboxConversationId: conversationId },
  })
  expect(created.status(), await created.text()).toBe(201)
  const task = (await created.json()).data as { id: string; key: string }
  // Another project of this workspace, whose Inbox is off: the Inbox page would boot from it.
  const made = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E No Inbox ${RUN}`, slug: `e2e-tasks-no-inbox-${RUN}` },
  })
  expect(made.status(), await made.text()).toBe(201)
  const other = (await made.json()).data.project as { id: string }
  const switched = await page.request.post('/api/projects/active', { data: { projectId: other.id } })
  expect(switched.ok()).toBeTruthy()

  try {
    await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
    const back = page.getByTestId('task-inbox-conversation-link')
    await expect(back).toContainText(SUBJECT, { timeout: PAGE_LOAD })
    expect((await getActiveProjectViaApi(page.request)).id).toBe(other.id)

    await back.click()
    await expect(page).toHaveURL(new RegExp(`conversationId=${conversationId}`))
    await expect(page.getByRole('heading', { name: SUBJECT })).toBeVisible({ timeout: PAGE_LOAD })
    expect((await getActiveProjectViaApi(page.request)).id).toBe(projectId)
  } finally {
    await page.request.delete(`/api/tasks/projects/personal/${task.id}`)
  }
})
