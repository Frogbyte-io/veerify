import { describe, expect, it } from 'vitest'

import {
  TASK_KEY_PATTERN,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
  deriveTaskKey,
  formatTaskKey,
  needsRebalance,
  parseTaskRef,
  positionBetween,
} from '../lib/tasks'

describe('task constants', () => {
  it('labels every status, type and priority', () => {
    expect(TASK_STATUSES.map((status) => TASK_STATUS_LABELS[status])).toEqual([
      'Backlog',
      'Todo',
      'In progress',
      'Waiting',
      'Review',
      'Done',
    ])
    expect(TASK_TYPES.map((type) => TASK_TYPE_LABELS[type])).toEqual(['Bug', 'Story', 'Task'])
    expect(TASK_PRIORITIES.map((priority) => TASK_PRIORITY_LABELS[priority])).toEqual([
      'No priority',
      'Low',
      'Medium',
      'High',
      'Urgent',
    ])
  })
})

describe('task keys', () => {
  it('formats a key and number', () => {
    expect(formatTaskKey('VEER', 31)).toBe('VEER-31')
  })

  it('parses a ref case-insensitively', () => {
    expect(parseTaskRef('veer-31')).toEqual({ key: 'VEER', number: 31 })
    expect(parseTaskRef('VEER-2147483647')).toEqual({ key: 'VEER', number: 2147483647 })
  })

  it('rejects refs that are not KEY-<positive int>', () => {
    for (const ref of ['VEER-0', 'VEER', '1-2', 'VEER-1x', 'VEER-2147483648', 'VEER-9999999999']) {
      expect(parseTaskRef(ref), ref).toBeNull()
    }
  })

  it('derives a key from the project name', () => {
    expect(deriveTaskKey('Veerify')).toBe('VEER')
    expect(deriveTaskKey('my app')).toBe('MYAP')
    expect(deriveTaskKey('3d')).toBe('T3D')
    expect(deriveTaskKey('Ø')).toBe('TX')
  })

  it('derives keys that match the key pattern', () => {
    for (const name of ['Veerify', 'my app', '3d', 'Ø', '', 'a', '1234567']) {
      expect(deriveTaskKey(name), name).toMatch(TASK_KEY_PATTERN)
    }
  })
})

describe('positions', () => {
  it('places between neighbours', () => {
    expect(positionBetween(null, null)).toBe(1024)
    expect(positionBetween(2048, null)).toBe(3072)
    expect(positionBetween(null, 2048)).toBe(1024)
    expect(positionBetween(1024, 2048)).toBe(1536)
  })

  it('needs a rebalance when neighbours are too close', () => {
    expect(needsRebalance(1, 1 + 1e-7)).toBe(true)
    expect(needsRebalance(1, 2)).toBe(false)
    expect(needsRebalance(null, 2)).toBe(false)
  })
})

describe('epic keys', () => {
  it('formats and parses KEY-E<n>', async () => {
    const { formatEpicKey, parseEpicRef, parseTaskRef } = await import('~/lib/tasks')
    expect(formatEpicKey('VEER', 3)).toBe('VEER-E3')
    expect(parseEpicRef('veer-e3')).toEqual({ key: 'VEER', number: 3 })
    expect(parseEpicRef('VEER-3')).toBeNull()
    expect(parseEpicRef('VEER-E0')).toBeNull()
    expect(parseTaskRef('VEER-E3')).toBeNull()
  })
})

describe('personal keys', () => {
  it('reserves ME for personal tasks', async () => {
    const { deriveTaskKey, isReservedTaskKey, parseTaskRef, PERSONAL_TASK_KEY, PERSONAL_SPACE } =
      await import('~/lib/tasks')
    expect(PERSONAL_TASK_KEY).toBe('ME')
    expect(PERSONAL_SPACE).toBe('personal')
    expect(deriveTaskKey('Me')).toBe('MEX')
    expect(deriveTaskKey('Meet')).toBe('MEET')
    expect(isReservedTaskKey('ME')).toBe(true)
    expect(isReservedTaskKey('MEX')).toBe(false)
    expect(parseTaskRef('me-12')).toEqual({ key: 'ME', number: 12 })
  })
})
