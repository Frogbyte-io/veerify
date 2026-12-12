import { expect, test } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { createProjectViaApi, deleteProjectViaApi, setActiveProject } from './helpers/projects'

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const HOOK_ID = '123456789012345678'
const HOOK_TOKEN = 'e2e-token-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_abcdefghijklmnopqrstuWXYZ'
const HOOK_URL = `https://discord.com/api/webhooks/${HOOK_ID}/${HOOK_TOKEN}`

test.setTimeout(60_000)

test('a project admin adds, edits, tests and removes a Discord webhook', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })

  const projectSlug = `e2e-discord-${Date.now()}`
  const created = await createProjectViaApi(page.request, {
    name: 'Discord Webhooks',
    slug: projectSlug,
    tools: ['feedbackEnabled', 'supportEnabled', 'statusEnabled'],
  })
  await setActiveProject(page.request, created.project.id)

  try {
    // Non-Discord URLs are refused before anything is stored (SSRF guard).
    const probe = await page.request.post(`/api/projects/${projectSlug}/discord-webhooks`, {
      data: { name: 'probe', url: 'https://example.com/not-discord', events: ['new_feedback'] },
    })
    expect(probe.status()).toBe(400)

    await page.goto('/project/settings?tab=integrations', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('discord-webhooks-card')).toBeVisible({ timeout: 30_000 })

    await page.getByTestId('discord-webhook-add').click()
    await page.getByTestId('discord-webhook-name').fill('#feedback')
    await page.getByTestId('discord-webhook-url').fill(HOOK_URL)
    await page.getByTestId('discord-webhook-event-new_comment').check()

    const createResponse = page.waitForResponse(
      (r) => r.url().endsWith(`/api/projects/${projectSlug}/discord-webhooks`) && r.request().method() === 'POST'
    )
    await page.getByTestId('discord-webhook-save').click()
    const createdHook = await createResponse
    expect(createdHook.status()).toBe(201)
    const hook = (await createdHook.json()).data as { id: string; events: string[] }
    expect(hook.events).toEqual(['new_feedback', 'new_comment', 'new_conversation', 'sla_breach'])

    // The URL is masked: the id stays, the token does not.
    const hint = page.getByTestId(`discord-webhook-hint-${hook.id}`)
    await expect(hint).toHaveText(`discord.com/api/webhooks/${HOOK_ID}/…WXYZ`)
    const listed = await (await page.request.get(`/api/projects/${projectSlug}/discord-webhooks`)).text()
    expect(listed).not.toContain(HOOK_TOKEN)

    // Edit events without re-entering the URL
    await page.getByTestId(`discord-webhook-edit-${hook.id}`).click()
    await page.getByTestId('discord-webhook-event-sla_breach').uncheck()
    await page.getByTestId('discord-webhook-save').click()
    await expect(page.getByTestId(`discord-webhook-${hook.id}`)).not.toContainText('SLA breach')

    // Test message: the made-up webhook is refused by Discord (or Discord is unreachable); either way the row
    // shows the error instead of failing silently.
    await page.getByTestId(`discord-webhook-test-${hook.id}`).click()
    await expect(page.getByTestId(`discord-webhook-error-${hook.id}`)).toBeVisible({ timeout: 20_000 })

    await page.getByTestId(`discord-webhook-remove-${hook.id}`).click()
    await page.getByTestId('discord-webhook-remove-confirm').click()
    await expect(page.getByTestId(`discord-webhook-${hook.id}`)).toHaveCount(0)
    const after = (await (await page.request.get(`/api/projects/${projectSlug}/discord-webhooks`)).json()).data
    expect(after).toEqual([])
  } finally {
    await deleteProjectViaApi(page.request, projectSlug)
  }
})

test('@here is only kept while monitor_down is subscribed', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })

  const projectSlug = `e2e-discord-mention-${Date.now()}`
  const created = await createProjectViaApi(page.request, {
    name: 'Discord Mentions',
    slug: projectSlug,
    tools: ['feedbackEnabled', 'supportEnabled', 'statusEnabled'],
  })
  await setActiveProject(page.request, created.project.id)
  const base = `/api/projects/${projectSlug}/discord-webhooks`

  try {
    const without = await page.request.post(base, {
      data: { name: 'no-down', url: HOOK_URL, events: ['new_feedback'], mentionOnDown: true },
    })
    expect(without.status(), await without.text()).toBe(201)
    expect((await without.json()).data.mentionOnDown).toBe(false)

    const withDown = await page.request.post(base, {
      data: { name: 'down', url: HOOK_URL, events: ['monitor_down'], mentionOnDown: true },
    })
    expect(withDown.status(), await withDown.text()).toBe(201)
    const hook = (await withDown.json()).data as { id: string; mentionOnDown: boolean }
    expect(hook.mentionOnDown).toBe(true)

    // Keeping monitor_down keeps the flag; removing it clears the flag.
    const kept = await page.request.patch(`${base}/${hook.id}`, {
      data: { events: ['monitor_down', 'monitor_up'], mentionOnDown: true },
    })
    expect(kept.ok(), await kept.text()).toBeTruthy()
    expect((await kept.json()).data.mentionOnDown).toBe(true)

    const cleared = await page.request.patch(`${base}/${hook.id}`, { data: { events: ['monitor_up'] } })
    expect(cleared.ok(), await cleared.text()).toBeTruthy()
    expect((await cleared.json()).data.mentionOnDown).toBe(false)
  } finally {
    await deleteProjectViaApi(page.request, projectSlug)
  }
})
