import { describe, expect, it } from 'vitest'

import {
  AREA_COLORS,
  areaColorVar,
  areaLabel,
  areaNameKey,
  missingDefaultAreas,
  nextAreaColor,
  normalizeAreaName,
} from '~/lib/task-areas'
import { createTaskAreaSchema, updateTaskAreaSchema, updateTaskSchema } from '~/server/utils/task-input'
import { parseViewConfig, listFiltersFromState, defaultViewState } from '~/lib/task-view-config'
import { diffTaskActivity, describeTaskActivity } from '~/lib/task-activity'

describe('task areas lib', () => {
  it('normalises names', () => {
    expect(normalizeAreaName('  Ops   & delivery ')).toBe('Ops & delivery')
    expect(areaNameKey(' HARDWARE ')).toBe('hardware')
  })

  it('picks the first unused colour, then one from the name', () => {
    expect(nextAreaColor([])).toBe('orange')
    expect(nextAreaColor(['orange', 'teal'])).toBe('violet')
    const all = [...AREA_COLORS]
    expect(AREA_COLORS).toContain(nextAreaColor(all, 'Ops'))
    expect(nextAreaColor(all, 'Ops')).toBe(nextAreaColor(all, 'ops'))
  })

  it('lists the defaults a project does not have yet', () => {
    expect(missingDefaultAreas(['hardware', 'Ops']).map((area) => area.name)).toEqual([
      'Firmware',
      'Software',
      'Mechanical',
    ])
  })

  it('labels inherited areas and maps colours to theme variables', () => {
    expect(areaLabel(null)).toBe('No area')
    expect(areaLabel({ id: 'a', name: 'Firmware', color: 'teal', inherited: 'epic' })).toBe('Firmware · from epic')
    expect(areaLabel({ id: 'a', name: 'Firmware', color: 'teal', inherited: null })).toBe('Firmware')
    expect(areaColorVar('teal')).toBe('var(--area-teal)')
    expect(areaColorVar('#fff')).toBe('var(--muted-foreground)')
  })

  it('validates area and task inputs', () => {
    expect(createTaskAreaSchema.parse({ name: ' Hardware ' })).toEqual({ name: 'Hardware' })
    expect(createTaskAreaSchema.safeParse({ name: 'x', color: '#ff0000' }).success).toBe(false)
    expect(createTaskAreaSchema.safeParse({ name: 'x'.repeat(41) }).success).toBe(false)
    expect(updateTaskAreaSchema.safeParse({}).success).toBe(false)
    expect(updateTaskSchema.parse({ areaId: null })).toEqual({ areaId: null })
  })

  it('keeps the area filter, map layout and area grouping in views', () => {
    const config = parseViewConfig({ layout: 'map', grouping: 'area', filters: { area: 'none' } })
    expect(config.layout).toBe('map')
    expect(config.grouping).toBe('area')
    expect(config.filters.area).toBe('none')
    expect(listFiltersFromState({ ...defaultViewState(), area: 'a1' }).area).toBe('a1')
  })

  it('records area changes in the activity', () => {
    const base = { status: 'todo', type: 'task', priority: 'none', title: 'T', epicId: null, assigneeIds: [] }
    const entries = diffTaskActivity({ ...base, areaId: null }, { ...base, areaId: 'a1' })
    expect(entries).toEqual([{ kind: 'area_changed', data: { from: null, to: 'a1' } }])
    expect(describeTaskActivity(entries[0]!, () => '')).toBe('changed the area')
    expect(diffTaskActivity(base, { ...base, areaId: null })).toEqual([])
  })
})
