import { toast } from 'vue-sonner'
import type { PageCommand } from '~/lib/command-palette'
import { apiErrorMessage } from '~/lib/api-error'
import {
  bulkItem,
  bulkOutcome,
  changeMessage,
  doneToggleStatus,
  effectiveUndoItems,
  optimisticTask,
  pruneSelection,
  taskShortcut,
  toggleSelected,
  undoUpdateItems,
  UNDO_MS,
  type BulkAction,
  type BulkItem,
  type BulkPatch,
  type BulkResult,
  type QuickTask,
} from '~/lib/task-quick-actions'

/**
 * Quick actions for a page or component that lists tasks (Stage 09): the Done checkbox, bulk changes with an Undo
 * toast, selection, and the `X` / `D` / `Esc` shortcuts. Changes are optimistic and rolled back per task when the
 * server refuses them. The host provides:
 *
 * - `taskActionsList()`: the tasks shown (objects with id, key, projectId, status, priority, position, dueDate);
 * - `taskActionsReplace(tasks)`, `taskActionsRemove(ids)`, `taskActionsInsert(tasks)`: change what is shown;
 * - `taskActionsRefresh()`: a quiet refetch, run once every write has settled;
 * - optionally `taskActionsActive()` (shortcuts only while it is true) and `taskActionsBegin()` /
 *   `taskActionsEnd()` to hold back its own refetches while writes are in flight (default: `taskWritesInFlight`,
 *   which the host's refetch checks, setting `taskRefreshWanted` instead of applying a stale answer).
 */
// Options API mixins have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any

type Task = QuickTask & Record<string, unknown>

/** Whether a dialog, menu or sheet has the keyboard: shortcuts then belong to it. */
function overlayOpen(): boolean {
  return Boolean(document.querySelector('[role="dialog"], [role="menu"], [role="alertdialog"]'))
}

/** The task whose row or card holds focus (`data-task-id`), if any. */
function focusedTaskId(): string | null {
  const element = document.activeElement as HTMLElement | null
  const holder = element?.closest?.('[data-task-id]') as HTMLElement | null
  return holder?.dataset.taskId || null
}

const taskActionsMixin = {
  data() {
    return {
      selectedTaskIds: [] as string[],
      selectMode: false,
      taskWritesInFlight: 0,
      taskRefreshWanted: false,
      // The task whose row or card last held focus (the palette takes focus while it is open).
      lastFocusedTaskId: null as string | null,
    }
  },

  computed: {
    selectedTasks(this: Host): Task[] {
      const byId = new Map<string, Task>(this.taskActionsList().map((task: Task) => [task.id, task]))
      return this.selectedTaskIds.map((id: string) => byId.get(id)).filter(Boolean)
    },
  },

  mounted(this: Host) {
    document.addEventListener('keydown', this.onTaskActionKeydown)
    document.addEventListener('focusin', this.onTaskActionFocus)
  },

  beforeUnmount(this: Host) {
    document.removeEventListener('keydown', this.onTaskActionKeydown)
    document.removeEventListener('focusin', this.onTaskActionFocus)
  },

  methods: {
    taskActionsActive() {
      return true
    },

    taskActionsBegin(this: Host) {
      this.taskWritesInFlight++
      this.taskRefreshWanted = true
    },

    taskActionsEnd(this: Host) {
      this.taskWritesInFlight = Math.max(0, this.taskWritesInFlight - 1)
      if (this.taskWritesInFlight === 0 && this.taskRefreshWanted) {
        this.taskRefreshWanted = false
        this.taskActionsRefresh()
      }
    },

    isTaskSelected(this: Host, task: { id: string }): boolean {
      return this.selectedTaskIds.includes(task.id)
    },

    toggleTaskSelected(this: Host, task: { id: string }) {
      this.selectedTaskIds = toggleSelected(this.selectedTaskIds, task.id)
      this.selectMode = this.selectedTaskIds.length > 0 || this.selectMode
    },

    setSelectMode(this: Host, on: boolean) {
      this.selectMode = on
      if (!on) this.selectedTaskIds = []
    },

    clearTaskSelection(this: Host) {
      this.selectedTaskIds = []
      this.selectMode = false
    },

    /** Drops selected tasks that are no longer shown; hosts call it after applying a list. */
    pruneTaskSelection(this: Host) {
      const next = pruneSelection(this.selectedTaskIds, this.taskActionsList())
      if (next.length !== this.selectedTaskIds.length) this.selectedTaskIds = next
    },

    /** The Done checkbox: Done, or back to Todo when it is already Done. */
    toggleTaskDone(this: Host, task: Task) {
      return this.runTaskBulk('update', [task], { status: doneToggleStatus(task) })
    },

    markTasksDone(this: Host, tasks: Task[]) {
      const open = tasks.filter((task) => task.status !== 'done')
      if (open.length) return this.runTaskBulk('update', open, { status: 'done' })
    },

    deleteTasks(this: Host, tasks: Task[]) {
      return this.runTaskBulk('delete', tasks)
    },

    /** A change to the selection from the bulk bar; the selection stays, so several changes can follow. */
    bulkUpdateSelected(this: Host, patch: BulkPatch) {
      return this.runTaskBulk('update', this.selectedTasks, patch)
    },

    async bulkDeleteSelected(this: Host) {
      const tasks = this.selectedTasks
      this.clearTaskSelection()
      await this.runTaskBulk('delete', tasks)
    },

    async postTaskBulk(this: Host, action: BulkAction, items: BulkItem[], patch?: BulkPatch) {
      const response: any = await $fetch('/api/tasks/bulk', {
        method: 'POST',
        body: { action, items, ...(patch ? { patch } : {}) },
      })
      return (response?.data?.results || []) as BulkResult<Task>[]
    },

    /**
     * One change to `tasks`: shown at once, sent in one bulk request, and rolled back for each task the server did
     * not change. Offers Undo (5 s) unless `undo: false` or nothing changed.
     */
    async runTaskBulk(
      this: Host,
      action: BulkAction,
      tasks: Task[],
      patch: BulkPatch = {},
      options: { undo?: boolean } = {}
    ) {
      if (!tasks.length) return
      const before = tasks.map((task) => ({ ...task }))
      const byId = new Map(before.map((task) => [task.id, task]))
      // Assignees are shown once the server answers; everything else at once.
      if (action === 'delete') this.taskActionsRemove(before.map((task) => task.id))
      else if (action === 'update' && !patch.assigneeIds) {
        this.taskActionsReplace(before.map((task) => optimisticTask(task, patch)))
      }
      this.taskActionsBegin()
      try {
        const results = await this.postTaskBulk(
          action,
          before.map((task) => bulkItem(task)),
          action === 'update' ? patch : undefined
        )
        const outcome = bulkOutcome(results)
        const changed = outcome.ok.map((item) => item.task).filter(Boolean) as Task[]
        if (changed.length) this.taskActionsReplace(changed)
        const failed = outcome.failed.map((item) => byId.get(item.taskId)).filter(Boolean) as Task[]
        if (failed.length) {
          if (action === 'delete') this.taskActionsInsert(failed)
          else this.taskActionsReplace(failed)
          toast.error(outcome.message)
        }
        const done = outcome.ok.map((item) => byId.get(item.taskId)).filter(Boolean) as Task[]
        if (done.length) this.offerTaskUndo(action, done, patch, options.undo !== false)
      } catch (err) {
        if (action === 'delete') this.taskActionsInsert(before)
        else this.taskActionsReplace(before)
        toast.error(apiErrorMessage(err, 'Could not change the tasks'))
      } finally {
        this.taskActionsEnd()
      }
    },

    offerTaskUndo(this: Host, action: BulkAction, before: Task[], patch: BulkPatch, undoable: boolean) {
      const message = changeMessage(action, before, patch)
      const undoItems =
        action === 'delete'
          ? before.map((task) => bulkItem(task))
          : action === 'update'
            ? undoUpdateItems(before, patch)
            : null
      if (!undoable || !undoItems || (action === 'update' && !effectiveUndoItems(undoItems).length)) {
        toast.success(message)
        return
      }
      toast(message, {
        duration: UNDO_MS,
        action: { label: 'Undo', onClick: () => void this.undoTaskChange(action, before, undoItems) },
      })
    },

    /** Puts `before` back: a restore after a delete, or the old values after an update (skipping later changes). */
    async undoTaskChange(this: Host, action: BulkAction, before: Task[], items: BulkItem[]) {
      const restore = action === 'delete'
      const sent = restore ? items : effectiveUndoItems(items)
      if (!sent.length) return
      const sentIds = new Set(sent.map((item) => item.taskId))
      const shown = before.filter((task) => sentIds.has(task.id))
      if (restore) this.taskActionsInsert(shown)
      else this.taskActionsReplace(shown)
      this.taskActionsBegin()
      try {
        const results = await this.postTaskBulk(restore ? 'restore' : 'update', sent)
        const outcome = bulkOutcome(results)
        const changed = outcome.ok.map((item) => item.task).filter(Boolean) as Task[]
        if (changed.length) this.taskActionsReplace(changed)
        if (outcome.failed.length) {
          if (restore) this.taskActionsRemove(outcome.failed.map((item) => item.taskId))
          const conflicts = outcome.failed.filter((item) => item.statusCode === 409).length
          toast.error(
            conflicts === outcome.failed.length
              ? `${conflicts === 1 ? '1 task was' : `${conflicts} tasks were`} changed since and left as is`
              : outcome.message
          )
        }
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not undo'))
      } finally {
        // The refetch after the last write shows whatever the server kept.
        this.taskRefreshWanted = true
        this.taskActionsEnd()
      }
    },

    onTaskActionFocus(this: Host) {
      const id = focusedTaskId()
      if (id) this.lastFocusedTaskId = id
    },

    /** The task to act on with the keyboard: the focused row or card (or the last one focused, from the palette). */
    shortcutTask(this: Host, useLast = false): Task | null {
      const id = focusedTaskId() || (useLast ? this.lastFocusedTaskId : null)
      return this.taskActionsList().find((task: Task) => task.id === id) || null
    },

    /** `X`: select or unselect the focused task. Returns whether it acted. */
    shortcutSelect(this: Host, useLast = false): boolean {
      const task = this.shortcutTask(useLast)
      if (!task) return false
      this.toggleTaskSelected(task)
      return true
    },

    /** `D`: the selection (or else the focused task) to Done. Returns whether it acted. */
    shortcutDone(this: Host, useLast = false): boolean {
      if (this.selectedTasks.length) {
        void this.markTasksDone(this.selectedTasks)
        return true
      }
      const task = this.shortcutTask(useLast)
      if (!task) return false
      void this.markTasksDone([task])
      return true
    },

    onTaskActionKeydown(this: Host, event: KeyboardEvent) {
      const shortcut = taskShortcut(event)
      if (!shortcut || !this.taskActionsActive() || overlayOpen()) return
      let acted = false
      if (shortcut === 'select') acted = this.shortcutSelect()
      else if (shortcut === 'done') acted = this.shortcutDone()
      else if (this.selectMode || this.selectedTaskIds.length) {
        this.clearTaskSelection()
        acted = true
      }
      if (acted) event.preventDefault()
    },

    /** "This page" palette entries for the shortcuts. */
    taskActionCommands(this: Host): PageCommand[] {
      return [
        {
          id: 'tasks.select',
          title: 'Select task',
          icon: 'lucide:square-check',
          keywords: ['select', 'bulk', 'multiple'],
          shortcut: ['X'],
          run: () => void this.shortcutSelect(true),
        },
        {
          id: 'tasks.done',
          title: 'Mark done (selected or focused task)',
          icon: 'lucide:circle-check',
          keywords: ['done', 'complete', 'finish'],
          shortcut: ['D'],
          run: () => void this.shortcutDone(true),
        },
        {
          id: 'tasks.clear-selection',
          title: 'Clear selection',
          icon: 'lucide:x',
          keywords: ['deselect', 'unselect'],
          shortcut: ['Esc'],
          run: () => this.clearTaskSelection(),
        },
      ]
    },
  },
}

export default taskActionsMixin
