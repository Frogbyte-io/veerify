import { existsSync } from 'node:fs'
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
  ['get', '/api/projects/{slug}/statuses'],
  ['post', '/api/projects/{slug}/statuses'],
  ['get', '/api/projects/{slug}/github'],
  ['put', '/api/projects/{slug}/github'],
  // Inbox settings → Website forms
  ['get', '/api/support/projects/{projectId}/forms'],
  ['post', '/api/support/projects/{projectId}/forms'],
  // Marketing settings
  ['get', '/api/marketing/projects/{projectId}/site'],
  // Status settings
  ['get', '/api/status/projects/{projectId}/subscription'],
  ['put', '/api/status/projects/{projectId}/subscription'],
  ['get', '/api/projects/{slug}/discord-webhooks'],
  // Newsletter settings
  ['get', '/api/projects/{slug}/newsletter/lists'],
  ['put', '/api/projects/{slug}/newsletter/lists/{listId}'],
]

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
          `${method} ${path} accepts personal API keys`
        ).toBe(true)
      }
      const concrete = normalizeApiPath(path.replace(/\{[^}]+\}/g, 'x'))
      expect(concrete).not.toBeNull()
      expect(isBlockedApiPath(concrete!)).toBe(false)
    }
  )
})
