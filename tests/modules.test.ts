import { describe, expect, it } from 'vitest'

import {
  DEFAULT_PROJECT_MODULES,
  MODULE_KEYS,
  MODULES,
  PUBLIC_SITE_MODULE_KEYS,
  canHavePublicSite,
  hasPublicSiteTool,
  TOOL_PRESETS,
  isModuleEnabled,
  missingRequiredTools,
  isModuleKey,
  projectModulesFromTools,
  publicSiteLabel,
  resolveProjectModules,
} from '../lib/modules'

describe('module registry', () => {
  it('has a unique key and a default for every module', () => {
    expect(new Set(MODULE_KEYS).size).toBe(MODULES.length)
    for (const module of MODULES) {
      expect(DEFAULT_PROJECT_MODULES[module.key], `default for ${module.key}`).toBe(module.default)
    }
  })

  it('recognises module keys', () => {
    expect(isModuleKey('supportEnabled')).toBe(true)
    expect(isModuleKey('theme')).toBe(false)
    expect(isModuleKey(undefined)).toBe(false)
  })

  it('applies defaults when project settings leave a tool unset', () => {
    expect(resolveProjectModules(null)).toEqual({
      feedbackEnabled: true,
      roadmapEnabled: false,
      changelogEnabled: false,
      supportEnabled: false,
      marketingEnabled: false,
      statusEnabled: false,
      newsletterEnabled: false,
      tasksEnabled: false,
      ordersEnabled: false,
    })
  })

  it('lets project settings override defaults and ignores unrelated keys', () => {
    expect(
      resolveProjectModules({ feedbackEnabled: false, supportEnabled: true, theme: 'dark', roadmapEnabled: 'yes' })
    ).toEqual({
      feedbackEnabled: false,
      roadmapEnabled: false,
      changelogEnabled: false,
      supportEnabled: true,
      marketingEnabled: false,
      statusEnabled: false,
      newsletterEnabled: false,
      tasksEnabled: false,
      ordersEnabled: false,
    })
  })

  it('checks a single tool', () => {
    expect(isModuleEnabled({ marketingEnabled: true }, 'marketingEnabled')).toBe(true)
    expect(isModuleEnabled({}, 'marketingEnabled')).toBe(false)
  })

  it('stores every switch for a new project: picked tools on, the rest off', () => {
    expect(projectModulesFromTools([])).toEqual(Object.fromEntries(MODULE_KEYS.map((key) => [key, false])))
    const picked = projectModulesFromTools(['tasksEnabled', 'feedbackEnabled'])
    expect(Object.keys(picked).sort()).toEqual([...MODULE_KEYS].sort())
    expect(MODULE_KEYS.filter((key) => picked[key]).sort()).toEqual(['feedbackEnabled', 'tasksEnabled'])
    // Stored switches win over the legacy defaults
    expect(resolveProjectModules(projectModulesFromTools([])).feedbackEnabled).toBe(false)
  })

  it('knows which tools put pages on the public site', () => {
    expect([...PUBLIC_SITE_MODULE_KEYS].sort()).toEqual(['changelogEnabled', 'feedbackEnabled', 'roadmapEnabled'])
    expect(hasPublicSiteTool(projectModulesFromTools(['tasksEnabled', 'supportEnabled']))).toBe(false)
    expect(hasPublicSiteTool(projectModulesFromTools(['changelogEnabled']))).toBe(true)
    expect(hasPublicSiteTool(null)).toBe(false)
  })

  it('lets a Status-only project be made public without counting Status as a public tool', () => {
    const statusOnly = projectModulesFromTools(['statusEnabled'])
    // The visibility question (default: public) must not appear for an internal project that only watches servers
    expect(hasPublicSiteTool(statusOnly)).toBe(false)
    expect(canHavePublicSite(statusOnly)).toBe(true)
    expect(canHavePublicSite(projectModulesFromTools(['tasksEnabled']))).toBe(false)
    expect(publicSiteLabel({ isPublic: true, modules: statusOnly })).toBe('Public')
    expect(publicSiteLabel({ isPublic: false, modules: statusOnly })).toBe('No public site')
  })

  it('labels the public site in project lists', () => {
    expect(publicSiteLabel({ isPublic: true, modules: projectModulesFromTools(['tasksEnabled']) })).toBe(
      'No public site'
    )
    expect(publicSiteLabel({ isPublic: true, modules: projectModulesFromTools(['roadmapEnabled']) })).toBe('Public')
    expect(publicSiteLabel({ isPublic: false, modules: projectModulesFromTools(['feedbackEnabled']) })).toBe('Private')
    expect(publicSiteLabel({ isPublic: false })).toBe('Private')
  })

  it('suggests the tools a pick builds on', () => {
    expect(missingRequiredTools(['roadmapEnabled'])).toEqual([{ tool: 'feedbackEnabled', neededBy: 'roadmapEnabled' }])
    expect(missingRequiredTools(['roadmapEnabled', 'feedbackEnabled'])).toEqual([])
    expect(missingRequiredTools([])).toEqual([])
  })

  it('has presets made of real tools whose dependencies are included', () => {
    for (const preset of TOOL_PRESETS) {
      expect(
        preset.tools.every((tool) => MODULE_KEYS.includes(tool)),
        preset.id
      ).toBe(true)
      expect(missingRequiredTools(preset.tools), preset.id).toEqual([])
    }
  })
})
