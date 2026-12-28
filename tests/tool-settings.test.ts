import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODULES, moduleSettingsUrl } from '~/lib/modules'
import { isProjectOnlyRoute } from '~/lib/project-scope'
import { isProtectedRoute, legacyFeedbackSettingsRedirect } from '~/lib/route-guard'
import { SIDEBAR_NAV_GROUPS } from '~/lib/sidebar-nav'
import { isBlockedApiPath, normalizeApiPath } from '~/server/mcp/api-bridge'
import { openapiPaths } from '~/server/generated/openapi-routes'

const ROOT = resolve(__dirname, '..')

describe('tool settings pages', () => {
  it('gives every tool with settings one page at <tool>/settings', () => {
    const withSettings = MODULES.filter((module) => module.settingsUrl).map((module) => module.key)
    expect(withSettings).toEqual([
      'feedbackEnabled',
      'supportEnabled',
      'marketingEnabled',
      'statusEnabled',
      'newsletterEnabled',
      'ordersEnabled',
    ])
    expect(moduleSettingsUrl('roadmapEnabled')).toBeNull()
    expect(moduleSettingsUrl('changelogEnabled')).toBeNull()

    for (const module of MODULES) {
      if (!module.settingsUrl) continue
      expect(module.settingsUrl, module.key).toMatch(/\/settings$/)
      expect(existsSync(resolve(ROOT, `pages${module.settingsUrl}.vue`)), `${module.settingsUrl} page`).toBe(true)
      expect(isProtectedRoute(module.settingsUrl), `${module.settingsUrl} protected`).toBe(true)
      expect(isProjectOnlyRoute(module.settingsUrl), `${module.settingsUrl} project-only`).toBe(true)
    }
  })

  it('links the settings page from the sidebar group of tools that have one', () => {
    const urls = (id: string) => SIDEBAR_NAV_GROUPS.find((group) => group.id === id)!.items.map((item) => item.url)
    expect(urls('support')).toContain('/inbox/settings')
    expect(urls('marketing')).toContain('/marketing/settings')
    expect(urls('newsletter')).toContain('/newsletter/settings')
    // Feedback and Status share the Project group: their settings open from the tool's page header instead.
    expect(urls('project')).not.toContain('/feedback/settings')
    expect(urls('project')).not.toContain('/dashboard/status/settings')
  })

  it('forwards the old Feedback settings view to its page', () => {
    expect(legacyFeedbackSettingsRedirect('/feedback', '?view=settings')).toBe('/feedback/settings')
    expect(legacyFeedbackSettingsRedirect('/feedback', '?view=settings&section=github&githubConnected=1')).toBe(
      '/feedback/settings?tab=github&githubConnected=1'
    )
    expect(legacyFeedbackSettingsRedirect('/feedback', '?product=app&view=settings&section=statuses')).toBe(
      '/feedback/settings?tab=statuses'
    )
    expect(legacyFeedbackSettingsRedirect('/feedback/', '?view=settings')).toBe('/feedback/settings')
    expect(legacyFeedbackSettingsRedirect('/feedback', '?product=app')).toBeNull()
    expect(legacyFeedbackSettingsRedirect('/feedback/settings', '?view=settings')).toBeNull()
  })
})

// Every setting on these pages must be reachable by an agent: a documented, tagged operation that accepts
// personal API keys and that `call_api` does not refuse.
const SETTINGS_OPERATIONS: [string, string][] = [
  // Project settings → Tools, API keys
  ['put', '/api/projects/{slug}'],
  ['get', '/api/projects/{slug}/api-keys'],
  ['post', '/api/projects/{slug}/api-keys'],
  ['delete', '/api/projects/{slug}/api-keys/{keyId}'],
  // Feedback settings
  ['get', '/api/projects/{slug}/categories'],
  ['post', '/api/projects/{slug}/categories'],
  ['put', '/api/projects/{slug}/categories/{categoryId}'],
  ['delete', '/api/projects/{slug}/categories/{categoryId}'],
  ['get', '/api/projects/{slug}/statuses'],
  ['post', '/api/projects/{slug}/statuses'],
  ['put', '/api/projects/{slug}/statuses/{statusId}'],
  ['put', '/api/projects/{slug}/statuses/visibility'],
  ['delete', '/api/projects/{slug}/statuses/{statusId}'],
  ['get', '/api/projects/{slug}/feedback-github'],
  ['put', '/api/projects/{slug}/feedback-github'],
  ['get', '/api/projects/{slug}/feedback-github/repositories'],
  ['post', '/api/projects/{slug}/feedback-github/connect'],
  // Inbox settings → Macros
  ['get', '/api/support/macros'],
  ['post', '/api/support/macros'],
  ['put', '/api/support/macros/{id}'],
  ['delete', '/api/support/macros/{id}'],
  // Inbox settings → Website forms
  ['get', '/api/support/projects/{projectId}/forms'],
  ['post', '/api/support/projects/{projectId}/forms'],
  ['put', '/api/support/projects/{projectId}/forms/{formId}'],
  ['delete', '/api/support/projects/{projectId}/forms/{formId}'],
  // Marketing settings: Site and Search terms
  ['get', '/api/marketing/projects/{projectId}/site'],
  ['put', '/api/marketing/projects/{projectId}/site'],
  ['get', '/api/marketing/projects/{projectId}/terms'],
  ['post', '/api/marketing/projects/{projectId}/terms'],
  ['put', '/api/marketing/projects/{projectId}/terms/{termId}'],
  ['delete', '/api/marketing/projects/{projectId}/terms/{termId}'],
  // Marketing settings: Reports
  ['get', '/api/marketing/projects/{projectId}/reports'],
  ['put', '/api/marketing/projects/{projectId}/reports/schedule'],
  ['post', '/api/marketing/projects/{projectId}/reports/recipients'],
  ['delete', '/api/marketing/projects/{projectId}/reports/recipients/{recipientId}'],
  ['post', '/api/marketing/projects/{projectId}/reports/links'],
  ['delete', '/api/marketing/projects/{projectId}/reports/links/{linkId}'],
  // Status settings
  ['get', '/api/status/projects/{projectId}/subscription'],
  ['put', '/api/status/projects/{projectId}/subscription'],
  ['get', '/api/status/projects/{projectId}/domain'],
  ['put', '/api/status/projects/{projectId}/domain'],
  ['delete', '/api/status/projects/{projectId}/domain'],
  ['post', '/api/status/projects/{projectId}/domain/verify'],
  ['get', '/api/projects/{slug}/discord-webhooks'],
  ['patch', '/api/projects/{slug}/discord-webhooks/{webhookId}'],
  // Newsletter settings
  ['get', '/api/projects/{slug}/newsletter/lists'],
  ['put', '/api/projects/{slug}/newsletter/lists/{listId}'],
  // Orders settings
  ['get', '/api/orders/addresses'],
  ['post', '/api/orders/addresses'],
  ['patch', '/api/orders/addresses/{addressId}'],
  ['delete', '/api/orders/addresses/{addressId}'],
  ['get', '/api/orders/payers'],
  ['post', '/api/orders/payers'],
  ['patch', '/api/orders/payers/{payerId}'],
  ['delete', '/api/orders/payers/{payerId}'],
  ['get', '/api/orders/projects/{projectId}/defaults'],
  ['put', '/api/orders/projects/{projectId}/defaults'],
]

/** `server/api/...` file of an operation: `/api/a/{b}` + put -> `a/[b].put.ts` or `a/[b]/index.put.ts`. */
function handlerFile(method: string, path: string): string {
  const route = path.replace(/^\/api\//, '').replace(/\{([^}]+)\}/g, '[$1]')
  const candidates = [`${route}.${method}.ts`, `${route}/index.${method}.ts`].map((file) =>
    resolve(ROOT, 'server/api', file)
  )
  const found = candidates.find((file) => existsSync(file))
  if (!found) throw new Error(`No handler file for ${method} ${path}`)
  return found
}

type Operation = { tags?: readonly string[]; security?: readonly Record<string, unknown>[] }

describe('settings are available to agents', () => {
  it.each(SETTINGS_OPERATIONS)(
    '%s %s is documented, tagged, key-friendly and not refused by call_api',
    (method, path) => {
      const operation = (openapiPaths as unknown as Record<string, Record<string, Operation>>)[path]?.[method]
      expect(operation, `${method} ${path} documented`).toBeTruthy()
      expect(operation!.tags?.length, `${method} ${path} tagged`).toBeGreaterThan(0)
      if (operation!.security) {
        expect(
          operation!.security.some((entry) => 'userApiKeyAuth' in entry),
          `${method} ${path} documents personal API keys`
        ).toBe(true)
      }
      // What decides whether keys work is the handler: it must not require a browser session.
      const source = readFileSync(handlerFile(method, path), 'utf8')
      expect(source, `${method} ${path} handler`).not.toMatch(/requireInteractiveSession|auth\.api\.getSession/)
      const concrete = normalizeApiPath(path.replace(/\{[^}]+\}/g, 'x'))
      expect(concrete).not.toBeNull()
      expect(isBlockedApiPath(concrete!)).toBe(false)
    }
  )
})
