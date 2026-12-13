import { describe, expect, it } from 'vitest'
import {
  groupPlanChanges,
  isActionablePlanKind,
  planAge,
  planChangeEpicKey,
  planOutlineLine,
  proposedPlanEdges,
  type PlanChangeDto,
} from '~/lib/task-plan'

const ref = (key: string, epicKey: string | null = null) => ({
  id: `id-${key}`,
  key,
  title: key,
  status: 'todo',
  epicId: epicKey ? `id-${epicKey}` : null,
  epicKey,
})

const change = (over: Partial<PlanChangeDto>): PlanChangeDto =>
  ({ id: 'c1', kind: 'risk', reason: 'r', state: 'open', stale: false, ...over }) as PlanChangeDto

describe('plan outline', () => {
  it('writes one line per task, without pipes or line breaks inside cells', () => {
    expect(
      planOutlineLine({
        key: 'ACME-4',
        status: 'todo/blocked',
        area: 'Hardware',
        epic: 'ACME-E1',
        needs: ['ACME-2', 'ACME-3'],
        checklist: { done: 1, total: 3 },
        title: 'Order parts | rev B\nnow',
      })
    ).toBe('ACME-4 | todo/blocked | Hardware | ACME-E1 | needs ACME-2,ACME-3 | 1/3 | Order parts / rev B now')
    expect(planOutlineLine({ key: 'ACME-5', status: 'done', area: null, epic: null, needs: [], title: 'X' })).toBe(
      'ACME-5 | done | - | - | - | - | X'
    )
  })
})

describe('plan changes in the panel', () => {
  it('groups open changes by kind in panel order', () => {
    const groups = groupPlanChanges([
      change({ id: 'c1', kind: 'risk' }),
      change({ id: 'c2', kind: 'add_dependency' }),
      change({ id: 'c3', kind: 'remove_dependency' }),
      change({ id: 'c4', kind: 'set_area', state: 'applied' }),
    ])
    expect(groups.map((group) => [group.label, group.changes.map((c) => c.id)])).toEqual([
      ['Dependencies', ['c2', 'c3']],
      ['Risks', ['c1']],
    ])
  })

  it('draws only ticked, open, fresh added links (to needs from)', () => {
    const changes = [
      change({ id: 'c1', kind: 'add_dependency', taskId: 'b', needsTaskId: 'a' }),
      change({ id: 'c2', kind: 'add_dependency', taskId: 'c', needsTaskId: 'b' }),
      change({ id: 'c3', kind: 'remove_dependency', taskId: 'd', needsTaskId: 'a' }),
      change({ id: 'c4', kind: 'add_dependency', taskId: 'e', needsTaskId: 'a', stale: true }),
      change({ id: 'c5', kind: 'add_dependency', taskId: 'f', needsTaskId: 'a', state: 'applied' }),
    ]
    expect(proposedPlanEdges(changes, ['c1', 'c3', 'c4', 'c5'])).toEqual([{ from: 'a', to: 'b' }])
  })

  it('finds the epic Show opens', () => {
    expect(planChangeEpicKey(change({ kind: 'add_dependency', task: ref('A-2', 'A-E1') }))).toBe('A-E1')
    expect(planChangeEpicKey(change({ kind: 'add_dependency', task: ref('A-2'), needs: ref('A-1', 'A-E3') }))).toBe(
      'A-E3'
    )
    expect(planChangeEpicKey(change({ kind: 'set_area', epic: { id: 'e', key: 'A-E5', title: 'E' } }))).toBe('A-E5')
    expect(planChangeEpicKey(change({ kind: 'risk', task: ref('A-9') }))).toBeNull()
  })

  it('knows which kinds Apply writes', () => {
    expect(isActionablePlanKind('add_dependency')).toBe(true)
    expect(isActionablePlanKind('set_parent_epic')).toBe(true)
    expect(isActionablePlanKind('similar_tasks')).toBe(false)
    expect(isActionablePlanKind('missing_tasks')).toBe(false)
  })

  it('says how old a proposal is', () => {
    const now = Date.parse('2027-01-10T12:00:00Z')
    expect(planAge('2027-01-10T11:59:50Z', now)).toBe('just now')
    expect(planAge('2027-01-10T11:57:00Z', now)).toBe('3 min ago')
    expect(planAge('2027-01-10T10:00:00Z', now)).toBe('2 h ago')
    expect(planAge('2027-01-07T12:00:00Z', now)).toBe('3 d ago')
  })
})
