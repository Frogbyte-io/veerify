import { describe, expect, it } from 'vitest'
import { waitingChipText } from '~/lib/task-dependencies'
import { optimisticTask, undoUpdateItems, type QuickTask } from '~/lib/task-quick-actions'
import taskWaitingAskMixin from '~/lib/task-waiting-ask-mixin'

const task = (over: Partial<QuickTask> = {}): QuickTask => ({
  id: 't1',
  key: 'ACME-1',
  projectId: 'p1',
  status: 'todo',
  priority: 'none',
  position: 2048,
  dueDate: null,
  ...over,
})

describe('Waiting on lists', () => {
  it('shows a task as Waiting at once, with what it waits on', () => {
    const now = new Date('2026-12-12T10:00:00Z')
    const next = optimisticTask(task(), { status: 'waiting', waitingReason: 'Parts', waitingUntil: '2026-12-20' }, now)
    expect(next.waiting).toEqual({ reason: 'Parts', until: '2026-12-20', since: now.toISOString() })
    expect(
      optimisticTask(task({ status: 'waiting', waiting: { reason: 'x', until: null } }), { status: 'todo' }).waiting
    ).toBeNull()
  })

  it('undoes leaving Waiting with the reason and date it had', () => {
    const before = task({ status: 'waiting', waiting: { reason: 'Parts', until: '2026-12-20' } })
    const [item] = undoUpdateItems([before], { status: 'todo' }, new Map())!
    expect(item!.patch).toEqual({
      status: 'waiting',
      position: 2048,
      waitingReason: 'Parts',
      waitingUntil: '2026-12-20',
    })
    const [entering] = undoUpdateItems([task()], { status: 'waiting', waitingReason: 'Parts' }, new Map())!
    expect(entering!.patch).toEqual({ status: 'todo', position: 2048 })
  })

  it('words the chip from the reason and the date', () => {
    const format = (date: string) => `on ${date}`
    expect(waitingChipText({ reason: 'Parts', until: '2026-12-20' }, format)).toBe('Parts · back on 2026-12-20')
    expect(waitingChipText({ reason: null, until: null }, format)).toBe('Waiting')
    expect(waitingChipText({ reason: 'Signed quote back from the manufacturer', until: null }, format)).toBe(
      'Signed quote back from the…'
    )
  })
})

describe('taskWaitingAskMixin', () => {
  function host() {
    const self: Record<string, any> = { ...taskWaitingAskMixin.data() }
    for (const [name, method] of Object.entries(taskWaitingAskMixin.methods)) self[name] = method.bind(self)
    return self
  }

  it('resolves with the answer, or null when the dialog closes', async () => {
    const h = host()
    const asked = h.askTaskWaiting(2)
    expect(h.waitingAsk).toEqual({ open: true, count: 2 })
    h.onWaitingAskConfirm({ waitingReason: 'Parts', waitingUntil: null })
    h.onWaitingAskOpen(false)
    await expect(asked).resolves.toEqual({ waitingReason: 'Parts', waitingUntil: null })

    const cancelled = h.askTaskWaiting(1)
    h.onWaitingAskOpen(false)
    await expect(cancelled).resolves.toBeNull()
  })

  it('a second ask cancels the first', async () => {
    const h = host()
    const first = h.askTaskWaiting(1)
    const second = h.askTaskWaiting(1)
    await expect(first).resolves.toBeNull()
    h.onWaitingAskConfirm({ waitingReason: null, waitingUntil: '2027-01-04' })
    await expect(second).resolves.toEqual({ waitingReason: null, waitingUntil: '2027-01-04' })
  })
})
