import { toast } from 'vue-sonner'
import type { PageCommand } from '~/lib/command-palette'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { completionMessage, nowReady } from '~/lib/task-dependencies'
import {
  bulkItem,
  bulkOutcome,
  changeMessage,
  chunkItems,
  doneToggleStatus,
  effectiveUndoItems,
  optimisticTask,
  pruneSelection,
  taskShortcut,
  toggleSelected,
  undoDeleteItems,
  undoUpdateItems,
  UNDO_MS,
  UNKNOWN_OUTCOME,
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

/** A move between personal tasks and a project whose answer was lost: the list re-read shows where the task is. */
const UNCONFIRMED_MOVE = 'Could not confirm the move; showing the tasks as saved'

/** How far apart two agreeing reads of an uncertain task must be before it counts as settled. */
export const UNCERTAIN_SETTLE_MS = 2000

/** The `seen` value of a task that is gone (404) or no longer open (403). */
const GONE = 'gone'

/** A task whose write got no usable answer: its space and the last saved state read (`updatedAt`, or gone). */
type UncertainTask = { space: string; seen: string | null; at: number }

const taskActionsMixin = {
  data() {
    return {
      selectedTaskIds: [] as string[],
      selectMode: false,
      taskWritesInFlight: 0,
      taskRefreshWanted: false,
      // The task whose row or card last held focus (the palette takes focus while it is open).
      lastFocusedTaskId: null as string | null,
      // Bumped when the list's writes no longer count (another project); a write started before is ignored.
      taskWriteEpoch: 0,
      // Tasks with a write in flight: one write per task at a time, so snapshots are of saved values.
      pendingTaskIds: [] as string[],
      // Tasks whose last write got no usable answer, by id with their space: they stay claimed (no new action starts
      // from a value that may not be saved) until their saved state is read back.
      uncertainTasks: {} as Record<string, UncertainTask>,
      uncertainTimer: null as ReturnType<typeof setTimeout> | null,
      // The write epoch whose read-back is running, if any (a list left behind never blocks the next one's).
      resolvingUncertain: null as number | null,
      // The task the action sheet (long press, "…", right-click) is open for; the sheet shows it as listed now.
      actionsTaskId: null as string | null,
      // What the sheet shows: everything, or only the people (a swipe left or Assign).
      actionsFocus: 'all' as 'all' | 'assign',
    }
  },

  computed: {
    /** The task the action sheet is for, as the list shows it now (null once it leaves the list). */
    actionsTask(this: Host): Task | null {
      if (!this.actionsTaskId) return null
      return this.taskActionsList().find((task: Task) => task.id === this.actionsTaskId) || null
    },
    selectedTasks(this: Host): Task[] {
      const byId = new Map<string, Task>(this.taskActionsList().map((task: Task) => [task.id, task]))
      return this.selectedTaskIds.map((id: string) => byId.get(id)).filter(Boolean)
    },
  },

  watch: {
    // The sheet's task left the list (deleted, filtered out, moved elsewhere): the sheet is closed for good.
    actionsTask(this: Host, value: Task | null) {
      if (!value && this.actionsTaskId) this.actionsTaskId = null
    },
  },

  mounted(this: Host) {
    document.addEventListener('keydown', this.onTaskActionKeydown)
    document.addEventListener('focusin', this.onTaskActionFocus)
  },

  beforeUnmount(this: Host) {
    if (this.uncertainTimer) clearTimeout(this.uncertainTimer)
    this.taskWriteEpoch++
    document.removeEventListener('keydown', this.onTaskActionKeydown)
    document.removeEventListener('focusin', this.onTaskActionFocus)
  },

  methods: {
    taskActionsActive() {
      return true
    },

    /** Hosts drop whatever they still show for these tasks as pending (the board's move overlay) once settled. */
    taskActionsSettled(_ids: string[]) {},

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

    /**
     * Sends a bulk request in chunks the server accepts and returns every item's result, in order. A chunk whose
     * request fails reports each of its items as failed with that error, so the chunks that did commit keep their
     * results (and their Undo).
     */
    async postTaskBulk(this: Host, action: BulkAction, items: BulkItem[], patch?: BulkPatch) {
      const results: BulkResult<Task>[] = []
      for (const chunk of chunkItems(items)) {
        try {
          const response: any = await $fetch('/api/tasks/bulk', {
            method: 'POST',
            body: { action, items: chunk, ...(patch ? { patch } : {}) },
          })
          const answered = (response?.data?.results || []) as BulkResult<Task>[]
          results.push(...answered)
          // An item the answer leaves out may or may not have been written.
          const seen = new Set(answered.map((result) => result.taskId))
          for (const item of chunk) {
            if (seen.has(item.taskId)) continue
            results.push({
              projectId: item.projectId,
              taskId: item.taskId,
              ok: false,
              error: { statusCode: 0, code: UNKNOWN_OUTCOME, message: 'No answer for this task' },
            })
          }
        } catch (err) {
          // A refusal (4xx) changed nothing. Anything else (no answer, a server error) may have committed: its
          // outcome is unknown, so nothing is rolled back and the list re-reads instead.
          const status = apiErrorStatus(err) || 0
          const refused = status >= 400 && status < 500
          const error = {
            statusCode: status,
            code: refused ? 'REQUEST_FAILED' : UNKNOWN_OUTCOME,
            message: refused
              ? apiErrorMessage(err, 'Could not change the tasks')
              : 'Could not confirm the change; showing the tasks as saved',
          }
          for (const item of chunk) results.push({ projectId: item.projectId, taskId: item.taskId, ok: false, error })
        }
      }
      return results
    },

    /**
     * Forgets writes of a list the page has left (another project): their answers are dropped, and they no longer
     * hold back the new list's reads. Hosts call it when what they show changes underneath.
     */
    resetTaskWrites(this: Host) {
      this.taskWriteEpoch++
      this.taskWritesInFlight = 0
      this.taskRefreshWanted = false
      this.pendingTaskIds = []
      this.uncertainTasks = {}
      this.resolvingUncertain = null
      if (this.uncertainTimer) clearTimeout(this.uncertainTimer)
      this.uncertainTimer = null
      this.actionsTaskId = null
    },

    /** The tasks as the list shows them now (those it no longer shows as they were). */
    currentTasks(this: Host, tasks: Task[]): Task[] {
      const shown = new Map(this.taskActionsList().map((task: Task) => [task.id, task]))
      return tasks.map((task) => (shown.get(task.id) as Task | undefined) || task)
    },

    /** Marks tasks as being written; returns those that were not already (one write per task at a time). */
    claimTasks(this: Host, tasks: Task[]): Task[] {
      if (tasks.some((task) => this.uncertainTasks[task.id])) void this.resolveUncertainTasks()
      const free = tasks.filter((task) => !this.pendingTaskIds.includes(task.id))
      this.pendingTaskIds = [...this.pendingTaskIds, ...free.map((task) => task.id)]
      return free
    },

    releaseTasks(this: Host, tasks: Task[], epoch: number) {
      if (epoch !== this.taskWriteEpoch) return
      // Uncertain tasks stay claimed until resolveUncertainTasks has read them back.
      const ids = new Set(tasks.map((task) => task.id).filter((id) => !this.uncertainTasks[id]))
      this.pendingTaskIds = this.pendingTaskIds.filter((id: string) => !ids.has(id))
    },

    /** Tasks whose write got no usable answer: kept claimed, told, and read back from the server. */
    markUncertain(this: Host, tasks: Task[]) {
      if (!tasks.length) return
      const next = { ...this.uncertainTasks }
      for (const task of tasks) next[task.id] = { space: task.projectId ?? 'personal', seen: null, at: 0 }
      this.uncertainTasks = next
      const ids = new Set(this.pendingTaskIds)
      for (const task of tasks) ids.add(task.id)
      this.pendingTaskIds = [...ids]
      toast.error(
        tasks.length === 1
          ? `Could not confirm the change to ${tasks[0]!.key}; checking what was saved`
          : `Could not confirm the changes to ${tasks.length} tasks; checking what was saved`
      )
      void this.resolveUncertainTasks()
    },

    /**
     * Reads uncertain tasks back until their saved state holds still. The request that got no answer may still be
     * running on the server, so one read is not enough: a task is settled only when two reads at least
     * `UNCERTAIN_SETTLE_MS` apart agree (same `updatedAt`, or both say it is gone). Then the saved task replaces (or
     * re-adds) what is shown, or a task that is gone (404) or no longer open (403) leaves the list, and it is free
     * for new actions again. Anything else (429, 5xx, no answer) keeps the claim and tries again.
     */
    async resolveUncertainTasks(this: Host) {
      const epoch = this.taskWriteEpoch
      // One read-back per list at a time; a call while one runs is covered by it.
      if (this.resolvingUncertain === epoch) return
      if (this.uncertainTimer) {
        clearTimeout(this.uncertainTimer)
        this.uncertainTimer = null
      }
      this.resolvingUncertain = epoch
      let again = false
      try {
        again = await this.readBackUncertainTasks(epoch)
      } finally {
        if (this.resolvingUncertain === epoch) this.resolvingUncertain = null
      }
      if (again && epoch === this.taskWriteEpoch && !this.uncertainTimer) {
        this.uncertainTimer = setTimeout(() => void this.resolveUncertainTasks(), UNCERTAIN_SETTLE_MS)
      }
    },

    /** One pass over the uncertain tasks; returns whether some are still unsettled (another pass is due). */
    async readBackUncertainTasks(this: Host, epoch: number): Promise<boolean> {
      for (const id of Object.keys(this.uncertainTasks)) {
        const entry = this.uncertainTasks[id] as UncertainTask | undefined
        if (!entry) continue
        let seen: string | null = null
        let saved: Task | null = null
        try {
          const response: any = await $fetch(
            `/api/tasks/projects/${encodeURIComponent(entry.space)}/${encodeURIComponent(id)}`
          )
          saved = response?.data ?? null
          seen = saved ? String(saved.updatedAt) : null
        } catch (err) {
          const status = apiErrorStatus(err) || 0
          if (status === 404 || status === 403) seen = GONE
        }
        if (epoch !== this.taskWriteEpoch) return false
        const current = this.uncertainTasks[id] as UncertainTask | undefined
        if (!current || seen === null) continue
        const now = Date.now()
        if (current.seen !== seen || now - current.at < UNCERTAIN_SETTLE_MS) {
          // First reading, or the task changed since the last one (a late write landed): read again later.
          if (current.seen !== seen)
            this.uncertainTasks = { ...this.uncertainTasks, [id]: { ...current, seen, at: now } }
          continue
        }
        if (seen === GONE) this.taskActionsRemove([id])
        else if (saved) {
          if (this.taskActionsList().some((task: Task) => task.id === id)) this.taskActionsReplace([saved])
          // Not listed (an uncertain delete hid it, or it left the filter): whether it belongs here is the list's
          // call, so the list is read again instead of the task being added back.
          else this.taskRefreshWanted = true
        }
        this.taskActionsSettled([id])
        this.uncertainTasks = Object.fromEntries(
          Object.entries(this.uncertainTasks as Record<string, UncertainTask>).filter(([key]) => key !== id)
        )
        this.pendingTaskIds = this.pendingTaskIds.filter((item: string) => item !== id)
      }
      // A refresh asked for by a settled task runs now if no write holds it back.
      if (this.taskRefreshWanted && this.taskWritesInFlight === 0) {
        this.taskRefreshWanted = false
        this.taskActionsRefresh()
      }
      return Object.keys(this.uncertainTasks).length > 0
    },

    isTaskPending(this: Host, task: { id: string }): boolean {
      return this.pendingTaskIds.includes(task.id)
    },

    /**
     * One change to `tasks`: shown at once, sent as bulk requests, and rolled back for each task the server did not
     * change. Tasks with a write still in flight are left out, so a snapshot is always of saved values. Offers Undo
     * (5 s) unless `undo: false` or nothing changed.
     */
    async runTaskBulk(
      this: Host,
      action: BulkAction,
      tasks: Task[],
      patch: BulkPatch = {},
      options: { undo?: boolean; expectCurrent?: boolean } = {}
    ) {
      // Waiting asks why and until when first (Stage 12A), when the host can ask (`askTaskWaiting`).
      if (
        action === 'update' &&
        patch.status === 'waiting' &&
        patch.waitingReason === undefined &&
        patch.waitingUntil === undefined &&
        typeof this.askTaskWaiting === 'function' &&
        tasks.some((task) => task.status !== 'waiting')
      ) {
        const answer = await this.askTaskWaiting(tasks.length)
        if (!answer) return
        patch = { ...patch, ...answer }
        // Tasks already Waiting keep what they wait on; the rest are taken as the list shows them now (the dialog
        // may have been open while they changed).
        tasks = this.currentTasks(tasks).filter((task: Task) => task.status !== 'waiting')
      }
      const claimed: Task[] = this.claimTasks(tasks)
      if (!claimed.length) return
      const epoch = this.taskWriteEpoch
      const before = claimed.map((task) => ({ ...task }))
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
          before.map((task) => ({
            ...bulkItem(task),
            ...(options.expectCurrent && task.updatedAt ? { expectUpdatedAt: String(task.updatedAt) } : {}),
          })),
          action === 'update' ? patch : undefined
        )
        // The page moved on (another project): this answer belongs to a list that is gone.
        if (epoch !== this.taskWriteEpoch) return
        const outcome = bulkOutcome(results)
        const changed = outcome.ok.map((item) => item.task).filter(Boolean) as Task[]
        if (changed.length) this.taskActionsReplace(changed)
        const failed = outcome.failed.map((item) => byId.get(item.taskId)).filter(Boolean) as Task[]
        if (failed.length) {
          if (action === 'delete') this.taskActionsInsert(failed)
          else this.taskActionsReplace(failed)
          toast.error(outcome.message)
        }
        // Not known whether these changed: no Undo, and they stay as shown until their saved state is read back.
        if (outcome.unknown.length) {
          this.markUncertain(outcome.unknown.map((id: string) => byId.get(id)).filter(Boolean))
        }
        const stamps = new Map<string, string>()
        for (const result of results) if (result.ok && result.updatedAt) stamps.set(result.taskId, result.updatedAt)
        const done = outcome.ok.map((item) => byId.get(item.taskId)).filter(Boolean) as Task[]
        // Stage 12A: what the completion made ready.
        const readyNow =
          patch.status === 'done'
            ? [
                ...new Set(
                  changed
                    .filter((task) => byId.get(task.id)?.status !== 'done')
                    .flatMap((task) => nowReady(task as never))
                    .map((ref) => ref.key)
                ),
              ]
            : []
        if (done.length) this.offerTaskUndo(action, done, patch, stamps, options.undo !== false, readyNow)
      } catch (err) {
        if (epoch !== this.taskWriteEpoch) return
        if (action === 'delete') this.taskActionsInsert(before)
        else this.taskActionsReplace(before)
        toast.error(apiErrorMessage(err, 'Could not change the tasks'))
      } finally {
        this.releaseTasks(claimed, epoch)
        if (epoch === this.taskWriteEpoch) this.taskActionsEnd()
      }
    },

    offerTaskUndo(
      this: Host,
      action: BulkAction,
      before: Task[],
      patch: BulkPatch,
      stamps: Map<string, string>,
      undoable: boolean,
      readyNow: string[] = []
    ) {
      const message = `${changeMessage(action, before, patch)}${readyNow.length ? ` · ${readyNow.join(', ')} now ready` : ''}`
      const undoItems =
        action === 'delete'
          ? undoDeleteItems(before, stamps)
          : action === 'update'
            ? undoUpdateItems(before, patch, stamps)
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

    /**
     * Puts `before` back: a restore after a delete, or the old values after an update. The server skips a task
     * changed since (409); those, and everything when the request fails, go back to what was shown just before.
     */
    async undoTaskChange(this: Host, action: BulkAction, before: Task[], items: BulkItem[]) {
      const restore = action === 'delete'
      const wanted = restore ? items : effectiveUndoItems(items)
      const shownNow = new Map<string, Task>(this.taskActionsList().map((task: Task) => [task.id, { ...task }]))
      const claimed: Task[] = this.claimTasks(before.filter((task) => wanted.some((item) => item.taskId === task.id)))
      if (!claimed.length) return
      const claimedIds = new Set(claimed.map((task: Task) => task.id))
      const sent = wanted.filter((item) => claimedIds.has(item.taskId))
      const epoch = this.taskWriteEpoch
      // A restore adds back only rows the list does not show (someone may have restored the task already).
      const inserted = new Set(claimed.filter((task) => !shownNow.has(task.id)).map((task) => task.id))
      if (restore) this.taskActionsInsert(claimed)
      else this.taskActionsReplace(claimed)
      // What the list showed before the Undo, for the tasks it may have to go back to.
      const rollback = (ids: string[]) => {
        if (restore) {
          this.taskActionsRemove(ids.filter((id) => inserted.has(id)))
          return
        }
        const previous = ids.map((id) => shownNow.get(id)).filter(Boolean) as Task[]
        if (previous.length) this.taskActionsReplace(previous)
      }
      this.taskActionsBegin()
      try {
        const results = await this.postTaskBulk(restore ? 'restore' : 'update', sent)
        if (epoch !== this.taskWriteEpoch) return
        const outcome = bulkOutcome(results)
        const changed = outcome.ok.map((item) => item.task).filter(Boolean) as Task[]
        if (changed.length) this.taskActionsReplace(changed)
        if (outcome.unknown.length) {
          this.markUncertain(claimed.filter((task) => outcome.unknown.includes(task.id)))
        }
        if (outcome.failed.length) {
          rollback(outcome.failed.map((item) => item.taskId))
          const conflicts = outcome.failed.filter((item) => item.statusCode === 409).length
          toast.error(
            conflicts === outcome.failed.length
              ? `${conflicts === 1 ? '1 task was' : `${conflicts} tasks were`} changed since and left as is`
              : outcome.message
          )
        }
      } catch (err) {
        if (epoch !== this.taskWriteEpoch) return
        rollback(sent.map((item) => item.taskId))
        toast.error(apiErrorMessage(err, 'Could not undo'))
      } finally {
        this.releaseTasks(claimed, epoch)
        if (epoch === this.taskWriteEpoch) {
          // The refetch after the last write shows whatever the server kept.
          this.taskRefreshWanted = true
          this.taskActionsEnd()
        }
      }
    },

    /** Opens the action sheet for `task` (long press on phones, the "…" button or a right-click elsewhere). */
    openTaskActions(this: Host, task: Task) {
      this.actionsFocus = 'all'
      this.actionsTaskId = task.id
    },

    /** The sheet with only the people (a swipe left on a row, or its Assign button). */
    openTaskAssign(this: Host, task: Task) {
      this.actionsFocus = 'assign'
      this.actionsTaskId = task.id
    },

    closeTaskActions(this: Host) {
      this.actionsTaskId = null
    },

    /**
     * A change from the action sheet: one task, with Undo like the bulk bar. An assignee change replaces the whole
     * set, so it only applies while the task is as the sheet showed it (`expectUpdatedAt`; 409 otherwise).
     */
    async taskActionUpdate(this: Host, patch: BulkPatch) {
      const task = this.actionsTask
      this.closeTaskActions()
      if (task) await this.runTaskBulk('update', [task], patch, { expectCurrent: Boolean(patch.assigneeIds) })
    },

    async taskActionDelete(this: Host) {
      const task = this.actionsTask
      this.closeTaskActions()
      if (task) await this.runTaskBulk('delete', [task])
    },

    /**
     * Moves a task between personal tasks and a project (`to`: a project id or `personal`) through the transfer
     * endpoint, which decides who may; the list refetches after.
     */
    /**
     * Moves the sheet's task to `to`. `resolve` (optional) turns `to` into the destination id once the task is
     * claimed (No project, created on first use); a `null` answer means it could not and nothing moves.
     */
    async taskActionTransfer(this: Host, to: string, resolve: ((to: string) => Promise<string | null>) | null = null) {
      const task = this.actionsTask
      this.closeTaskActions()
      if (!task) return
      const claimed: Task[] = this.claimTasks([task])
      if (!claimed.length) return
      const epoch = this.taskWriteEpoch
      this.taskActionsBegin()
      try {
        if (resolve) {
          const resolved = await resolve(to)
          // Nothing moves once the page or its writes moved on while No project was looked up.
          if (!resolved || epoch !== this.taskWriteEpoch) return
          to = resolved
        }
        const response: any = await $fetch(`/api/tasks/projects/${task.projectId ?? 'personal'}/${task.id}/transfer`, {
          method: 'POST',
          body: { to },
        })
        if (epoch === this.taskWriteEpoch) {
          if (response?.data?.key) {
            toast.success(`Moved to ${to === 'personal' ? 'personal tasks' : 'the project'} as ${response.data.key}`)
          } else toast.error(UNCONFIRMED_MOVE)
        }
      } catch (err) {
        if (epoch === this.taskWriteEpoch) {
          const status = apiErrorStatus(err) || 0
          // Refused (4xx): nothing moved. Anything else may have moved it to the other space (where a read-back by its
          // old space cannot find it): the list re-read after this write shows where it is.
          if (status >= 400 && status < 500) toast.error(apiErrorMessage(err, 'Could not move the task'))
          else toast.error(UNCONFIRMED_MOVE)
        }
      } finally {
        this.releaseTasks(claimed, epoch)
        if (epoch === this.taskWriteEpoch) {
          this.taskRefreshWanted = true
          this.taskActionsEnd()
        }
      }
    },

    /**
     * A card dropped into `status` on the cross-project board, between same-space neighbours (`anchors`). Shown at
     * once, written through the task's own move endpoint (its project's permissions), rolled back on failure. A
     * task with a write still in flight is not moved again (the board lays it out where it is).
     */
    async moveTaskAcross(
      this: Host,
      task: Task,
      status: QuickTask['status'],
      anchors: { beforeId: string | null; afterId: string | null }
    ) {
      // Into Waiting: why and until when first (Stage 12A); cancelling puts the card back.
      let waiting: Pick<BulkPatch, 'waitingReason' | 'waitingUntil'> = {}
      if (status === 'waiting' && task.status !== 'waiting' && typeof this.askTaskWaiting === 'function') {
        const answer = await this.askTaskWaiting(1)
        // As the list shows it now: the dialog may have been open while it changed.
        task = this.currentTasks([task])[0] || task
        if (!answer) {
          this.taskActionsReplace([{ ...task }])
          return
        }
        waiting = answer
      }
      const claimed: Task[] = this.claimTasks([task])
      if (!claimed.length) {
        this.taskActionsReplace([{ ...task }])
        return
      }
      const epoch = this.taskWriteEpoch
      const before = { ...task }
      this.taskActionsReplace([{ ...task, status }])
      this.taskActionsBegin()
      try {
        const response: any = await $fetch(`/api/tasks/projects/${task.projectId ?? 'personal'}/${task.id}/move`, {
          method: 'POST',
          body: { status, ...anchors, ...waiting },
        })
        if (epoch !== this.taskWriteEpoch) return
        // An answer without the moved task says nothing about where it is: read back like an unanswered move.
        if (response?.data?.id === task.id) {
          this.taskActionsReplace([response.data])
          if (status === 'done' && before.status !== 'done' && nowReady(response.data).length) {
            toast.success(completionMessage(response.data))
          }
        } else this.markUncertain([before])
      } catch (err) {
        if (epoch !== this.taskWriteEpoch) return
        const status = apiErrorStatus(err) || 0
        if (status >= 400 && status < 500) {
          // Refused: nothing changed, the card goes back.
          this.taskActionsReplace([before])
          toast.error(apiErrorMessage(err, 'Could not move the task'))
        } else {
          // No usable answer: the move may have landed; the card stays locked until its saved state is read back.
          this.markUncertain([before])
        }
      } finally {
        this.releaseTasks(claimed, epoch)
        if (epoch === this.taskWriteEpoch) this.taskActionsEnd()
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
      // Also from the palette: nothing while the list has no selection (loading, an error, the timeline).
      if (!this.taskActionsActive()) return false
      const task = this.shortcutTask(useLast)
      if (!task) return false
      this.toggleTaskSelected(task)
      return true
    },

    /** `D`: the selection (or else the focused task) to Done. Returns whether it acted. */
    shortcutDone(this: Host, useLast = false): boolean {
      if (!this.taskActionsActive()) return false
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
      if (!shortcut || !this.taskActionsActive() || this.actionsTaskId || overlayOpen()) return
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
