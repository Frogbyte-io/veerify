<template>
  <div
    ref="root"
    class="fixed inset-0 z-50 grid grid-rows-[auto_minmax(0,1fr)_auto] bg-background"
    role="dialog"
    aria-modal="true"
    aria-label="Sort new tasks"
    tabindex="-1"
    data-testid="task-sort"
  >
    <!-- Top bar: title, rounds, actions. -->
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-card px-4 py-2.5">
      <div class="flex min-w-0 items-center gap-2">
        <Icon name="lucide:arrow-down-wide-narrow" class="h-4 w-4 shrink-0" />
        <b class="truncate text-sm" data-testid="task-sort-title">
          Sort {{ tasks.length }} new<template v-if="projectName"> · {{ projectName }}</template>
        </b>
      </div>
      <div v-if="session && !session.finished" class="flex flex-wrap items-center gap-1" data-testid="task-sort-rounds">
        <template v-for="(step, index) in rounds" :key="step.key">
          <Icon v-if="index" name="lucide:chevron-right" class="h-3.5 w-3.5 text-muted-foreground" />
          <button
            type="button"
            class="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors"
            :class="
              index === session.round
                ? 'border-primary bg-primary font-semibold text-primary-foreground'
                : step.done
                  ? 'border-success text-success'
                  : 'text-muted-foreground hover:text-foreground'
            "
            :aria-current="index === session.round ? 'step' : undefined"
            :data-testid="`task-sort-round-${step.key}`"
            @click="goTo(index)"
          >
            <Icon v-if="step.done && index !== session.round" name="lucide:check" class="h-3.5 w-3.5" />
            {{ step.name }}
            <span class="font-mono tabular-nums opacity-80">{{ step.sorted }}/{{ step.total }}</span>
          </button>
        </template>
      </div>
      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <template v-if="session && !session.finished && tasks.length">
          <span class="text-xs text-muted-foreground max-md:hidden">{{ roundInfo.question }}</span>
          <Button
            variant="outline"
            size="sm"
            :disabled="!session.undo.length"
            data-testid="task-sort-undo"
            @click="undo"
          >
            Undo
          </Button>
          <Button
            v-if="acceptable.length"
            variant="outline"
            size="sm"
            data-testid="task-sort-accept"
            @click="acceptSuggestions"
          >
            <Icon name="lucide:sparkles" class="mr-1.5 h-3.5 w-3.5" />
            Accept {{ acceptable.length }}
          </Button>
          <Button
            v-else
            variant="outline"
            size="sm"
            :disabled="!left.length || suggesting"
            data-testid="task-sort-suggest"
            @click="suggest"
          >
            <Icon
              :name="suggesting ? 'lucide:loader-circle' : 'lucide:sparkles'"
              class="mr-1.5 h-3.5 w-3.5"
              :class="suggesting ? 'animate-spin' : ''"
            />
            Suggest
          </Button>
          <Button size="sm" :variant="left.length ? 'outline' : 'default'" data-testid="task-sort-next" @click="next">
            {{ isLastRound ? 'Review changes' : 'Next round' }}
          </Button>
        </template>
        <Button variant="ghost" size="sm" :disabled="applying" data-testid="task-sort-close" @click="$emit('close')">
          {{ closeLabel }}
        </Button>
      </div>
    </div>

    <!-- Body. -->
    <div v-if="loading" class="grid gap-3 p-4" data-testid="task-sort-loading">
      <Skeleton v-for="n in 4" :key="n" class="h-16 w-full max-w-md rounded-lg" />
    </div>
    <div v-else-if="error" class="p-6 text-center" data-testid="task-sort-error">
      <p class="mb-3 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" data-testid="task-sort-retry" @click="load">Retry</Button>
    </div>
    <div v-else-if="!tasks.length" class="p-6 text-center text-sm text-muted-foreground" data-testid="task-sort-empty">
      Nothing new to sort. New tasks without a priority or an owner show up here.
    </div>
    <div
      v-else-if="session.finished"
      class="grid content-start gap-4 overflow-y-auto p-6"
      data-testid="task-sort-review"
    >
      <div class="max-w-3xl">
        <h2 class="text-lg font-semibold">{{ changesTitle }}</h2>
        <p class="text-sm text-muted-foreground">
          Nothing is saved until you apply.
          <span v-if="reviewed.length" data-testid="task-sort-reviewed">{{ reviewedText }}</span>
        </p>
      </div>
      <div v-if="changes.length" class="max-w-3xl divide-y rounded-lg border bg-card">
        <div
          v-for="change in changes"
          :key="change.taskId"
          class="flex items-baseline gap-3 px-3 py-2 text-sm"
          :data-testid="`task-sort-change-${change.key}`"
        >
          <span class="w-20 shrink-0 font-mono text-xs text-muted-foreground">{{ change.key }}</span>
          <span class="min-w-0 flex-1">
            <span class="font-medium">{{ change.title }}</span
            ><span class="text-muted-foreground">: {{ change.parts.join(', ') }}</span>
            <span v-if="failures[change.taskId]" class="block text-xs text-destructive">
              {{ failures[change.taskId] }}
            </span>
          </span>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button
          :disabled="(!changes.length && !reviewed.length) || applying"
          data-testid="task-sort-apply"
          @click="apply"
        >
          <Icon v-if="applying" name="lucide:loader-circle" class="mr-2 h-4 w-4 animate-spin" />
          {{ applyLabel }}
        </Button>
        <Button variant="outline" :disabled="applying" data-testid="task-sort-back" @click="back">Back</Button>
      </div>
      <p v-if="applyError" class="text-sm text-destructive" data-testid="task-sort-apply-error">{{ applyError }}</p>
    </div>
    <div
      v-else
      class="grid min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[290px_minmax(0,1fr)] md:grid-rows-1"
    >
      <!-- Tray: the cards still to sort (phones: one sideways row). -->
      <div
        class="flex min-h-0 gap-2 overflow-x-auto border-b bg-muted/40 p-3 max-md:max-h-52 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r"
        data-testid="task-sort-tray"
      >
        <div class="flex items-baseline justify-between text-xs text-muted-foreground max-md:hidden">
          <b class="text-sm text-foreground">To sort</b>
          <span data-testid="task-sort-left">{{ left.length }} left</span>
        </div>
        <div
          v-for="id in left"
          :key="id"
          :class="cardClass(id, true)"
          :data-sort-card="id"
          :data-testid="`task-sort-card-${byId[id].key}`"
          tabindex="0"
          @pointerdown="onPointerDown($event, id)"
          @click="selectCard(id)"
        >
          <span class="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            {{ byId[id].key }}<template v-if="byId[id].type === 'bug'"> · bug</template>
            <span v-for="chip in chipsOf(id)" :key="chip" class="rounded bg-muted px-1 font-sans">{{ chip }}</span>
          </span>
          <span class="font-medium leading-snug">{{ byId[id].title }}</span>
          <span
            v-if="suggestions[id]"
            class="text-[11.5px] leading-snug text-primary"
            :data-testid="`task-sort-suggestion-${byId[id].key}`"
          >
            <Icon name="lucide:sparkles" class="mr-0.5 inline h-3 w-3" />
            {{ columnLabel(suggestions[id].column) }} · {{ suggestions[id].reason }}
          </span>
        </div>
        <p v-if="!left.length" class="px-0.5 py-2 text-sm text-muted-foreground">
          All sorted in this round.{{ isLastRound ? '' : ' Next round →' }}
        </p>
      </div>

      <!-- Columns of the round. -->
      <div class="grid min-h-0 auto-cols-[minmax(168px,1fr)] grid-flow-col gap-2.5 overflow-auto p-3">
        <div
          v-for="column in columns"
          :key="column.id"
          class="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] rounded-lg border bg-card transition-colors"
          :class="overColumn === column.id ? 'border-primary bg-primary/5' : ''"
          :data-sort-col="column.id"
          :data-testid="`task-sort-column-${column.id}`"
          @click="dropOnColumn(column.id)"
        >
          <div class="flex cursor-pointer items-center gap-1.5 border-b px-2.5 py-2 text-sm font-semibold">
            <span
              v-if="round === 'who' && column.id !== upForGrabs"
              class="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-[10px]"
            >
              <img v-if="column.image" :src="column.image" alt="" class="h-full w-full object-cover" />
              <template v-else>{{ initials(column.label) }}</template>
            </span>
            <span class="truncate">{{ column.label }}</span>
            <span class="font-medium text-muted-foreground">{{ placed[column.id]?.length || 0 }}</span>
            <Kbd v-if="column.key" class="ml-auto">{{ column.key }}</Kbd>
          </div>
          <div class="grid min-h-20 cursor-pointer content-start gap-1.5 overflow-y-auto p-2">
            <span v-if="suggestedCount[column.id]" class="text-[11.5px] text-primary">
              <Icon name="lucide:sparkles" class="mr-0.5 inline h-3 w-3" />
              {{ suggestedCount[column.id] }} suggested
            </span>
            <div
              v-for="id in placed[column.id] || []"
              :key="id"
              :class="cardClass(id, false)"
              :data-sort-card="id"
              :data-testid="`task-sort-placed-${byId[id].key}`"
              tabindex="0"
              @pointerdown="onPointerDown($event, id)"
              @click.stop="selectCard(id)"
            >
              <span class="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                {{ byId[id].key }}
                <span v-for="chip in chipsOf(id)" :key="chip" class="rounded bg-muted px-1 font-sans">{{ chip }}</span>
              </span>
              <span class="font-medium leading-snug">{{ byId[id].title }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Hints. -->
    <div
      class="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-t bg-card px-4 py-2 text-xs text-muted-foreground"
      data-testid="task-sort-hints"
    >
      <template v-if="session && !session.finished && tasks.length">
        <span class="max-md:hidden">
          Drag a card onto a column, or press its key
          <template v-for="column in keyedColumns" :key="column.id">
            <Kbd>{{ column.key }}</Kbd></template
          >.
        </span>
        <span class="max-md:hidden"
          ><Kbd>↑</Kbd>/<Kbd>↓</Kbd> pick a card · <Kbd>Z</Kbd> undo · <Kbd>Enter</Kbd> next round</span
        >
        <span class="md:hidden">Tap a card, then a column.</span>
        <span v-if="suggestSource" data-testid="task-sort-source">{{ suggestSourceText }}</span>
      </template>
      <span v-else-if="session && session.finished">Apply saves everything at once.</span>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  advance,
  columnForKey,
  createSortSession,
  goToRound,
  placeCard,
  placeCards,
  PRIORITY_COLUMNS,
  roundColumns,
  roundProgress,
  roundTaskIds,
  SORT_ROUND_INFO,
  sortRoundsFor,
  SORT_UP_FOR_GRABS,
  sortBulkBody,
  sortChanges,
  sortReviewedIds,
  START_COLUMNS,
  stepSelection,
  undoLast,
  unsortedIds,
} from '~/lib/task-sort-rounds'
import { todayInZone } from '~/lib/task-timeline'
import { TASK_PRIORITY_LABELS } from '~/lib/tasks'

/** Pointer travel before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 6

/**
 * Sort in rounds (Stage 12D): a full-screen view that sorts a project's new tasks by priority, when to start and who,
 * by drag, keys or tap-then-column, with Suggest. Nothing is saved until Apply, which sends one bulk update. Used from
 * the Tasks board and (12H) from a meeting: `taskIds` limits the cards, `closeLabel` names the way back, and with
 * `applyChanges: false` the host applies the `finish` payload itself: `items` through bulk and `reviewed` (placed,
 * unchanged) through `POST …/sort/reviewed`, so they stop counting as new.
 */
export default {
  name: 'TaskSortRounds',
  props: {
    projectId: { type: String, required: true },
    projectName: { type: String, default: '' },
    /** Only these of the project's new tasks (null: all of them). */
    taskIds: { type: Array, default: null },
    closeLabel: { type: String, default: 'Close' },
    /** false: Apply only emits `finish` (the host writes the changes). */
    applyChanges: { type: Boolean, default: true },
  },
  emits: ['close', 'applied', 'finish'],
  data() {
    return {
      loading: true,
      error: null,
      tasks: [],
      people: [],
      areas: [],
      session: null,
      /** The current round's suggestions by task id: `{ column, reason }`. */
      suggestions: {},
      suggestSource: null,
      suggesting: false,
      suggestRequest: 0,
      applying: false,
      /** Unchanged tasks already marked as sorted by an earlier Apply (a retry after failures does not mark again). */
      marked: [],
      applyError: null,
      /** Task id → error message of the last Apply. */
      failures: {},
      drag: null,
      overColumn: null,
      justDragged: false,
      request: 0,
    }
  },
  computed: {
    byId() {
      return Object.fromEntries(this.tasks.map((task) => [task.id, task]))
    },
    round() {
      return this.session ? this.session.rounds[this.session.round] : 'priority'
    },
    roundInfo() {
      return SORT_ROUND_INFO[this.round]
    },
    isLastRound() {
      return this.session ? this.session.round === this.session.rounds.length - 1 : false
    },
    rounds() {
      if (!this.session) return []
      return this.session.rounds.map((key) => {
        const { sorted, total } = roundProgress(this.session, key)
        return { key, name: SORT_ROUND_INFO[key].name, sorted, total, done: total > 0 && sorted === total }
      })
    },
    columns() {
      return roundColumns(this.round, this.people, this.areas)
    },
    columnIds() {
      return this.columns.map((column) => column.id)
    },
    keyedColumns() {
      return this.columns.filter((column) => column.key)
    },
    upForGrabs() {
      return SORT_UP_FOR_GRABS
    },
    left() {
      return this.session ? unsortedIds(this.session) : []
    },
    placed() {
      if (!this.session) return {}
      const decided = this.session.decisions[this.round]
      const out = {}
      for (const id of roundTaskIds(this.session)) {
        const column = decided[id]
        if (column) (out[column] ||= []).push(id)
      }
      return out
    },
    acceptable() {
      return this.left.filter((id) => this.suggestions[id])
    },
    suggestedCount() {
      const out = {}
      for (const id of this.left) {
        const suggestion = this.suggestions[id]
        if (suggestion) out[suggestion.column] = (out[suggestion.column] || 0) + 1
      }
      return out
    },
    suggestSourceText() {
      return this.suggestSource === 'ai'
        ? 'Suggested with the workspace’s AI key.'
        : 'Suggested by simple rules. Add an AI key in Workspace settings for better ones.'
    },
    changes() {
      return this.session ? sortChanges(this.session, this.tasks, this.people, this.areas) : []
    },
    changesTitle() {
      const n = this.changes.length
      if (!n) return 'No changes'
      return `${n} ${n === 1 ? 'task changes' : 'tasks change'}`
    },
    applyLabel() {
      const n = this.changes.length
      if (!n && this.reviewed.length) return 'Mark as sorted'
      return n === 1 ? 'Apply 1 change' : `Apply ${n} changes`
    },
    /** Placed but unchanged: applying marks them as sorted, so they do not come back. */
    reviewed() {
      if (!this.session) return []
      return sortReviewedIds(this.session, this.tasks, this.changes).filter((id) => !this.marked.includes(id))
    },
    reviewedText() {
      const n = this.reviewed.length
      return n === 1
        ? '1 task stays as it is and is marked as sorted.'
        : `${n} tasks stay as they are and are marked as sorted.`
    },
  },
  watch: {
    projectId() {
      this.load()
    },
  },
  mounted() {
    window.addEventListener('keydown', this.onKeydown, true)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.cancelDrag)
    this.previousFocus = document.activeElement
    this.$refs.root?.focus({ preventScroll: true })
    this.load()
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.onKeydown, true)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.cancelDrag)
    this.cancelDrag()
    this.previousFocus?.focus?.({ preventScroll: true })
  },
  methods: {
    async load() {
      const request = ++this.request
      this.loading = true
      this.error = null
      try {
        const base = `/api/tasks/projects/${encodeURIComponent(this.projectId)}`
        const [response, areas] = await Promise.all([
          $fetch(`${base}/sort`),
          // The Where round (Stage 12G) only with areas; without them the sort keeps its three rounds.
          $fetch(`${base}/areas`).catch(() => ({ data: [] })),
        ])
        if (request !== this.request) return
        this.areas = (areas?.data || []).map(({ id, name, color }) => ({ id, name, color }))
        const data = response?.data || {}
        const only = this.taskIds ? new Set(this.taskIds) : null
        this.tasks = (data.tasks || []).filter((task) => !only || only.has(task.id))
        this.people = (data.people || []).map(({ userId, name, image }) => ({ userId, name, image }))
        this.session = createSortSession(
          this.tasks.map((task) => task.id),
          sortRoundsFor(this.areas.length > 0)
        )
        this.marked = []
        this.suggestions = {}
        this.suggestSource = null
        this.failures = {}
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load the new tasks')
      } finally {
        if (request === this.request) this.loading = false
      }
    },

    setSession(session) {
      if (session === this.session) return
      const roundChanged = session.round !== this.session.round
      this.session = session
      if (roundChanged) this.clearSuggestions()
      this.$nextTick(() => this.scrollSelectedIntoView())
    },

    clearSuggestions() {
      this.suggestions = {}
      this.suggestRequest++
      this.suggesting = false
    },

    scrollSelectedIntoView() {
      const id = this.session?.selected
      if (!id) return
      const el = this.$el?.querySelector?.(`[data-sort-card="${CSS.escape(id)}"]`)
      el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    },

    columnLabel(id) {
      return this.columns.find((column) => column.id === id)?.label || id
    },

    initials(name) {
      return (
        String(name || '')
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((word) => word[0].toUpperCase())
          .join('') || '?'
      )
    },

    /** Earlier rounds' decisions, and what the task has now for this round's field. */
    chipsOf(id) {
      const chips = []
      const { priority, start } = this.session.decisions
      if (this.round !== 'priority' && priority[id]) {
        chips.push(PRIORITY_COLUMNS.find((column) => column.id === priority[id])?.label)
      }
      if (this.round === 'who' && start[id]) chips.push(START_COLUMNS.find((column) => column.id === start[id])?.label)
      const task = this.byId[id]
      if (this.round === 'priority' && task.priority !== 'none')
        chips.push(`Currently ${TASK_PRIORITY_LABELS[task.priority]}`)
      if (this.round === 'who' && task.assignees.length) chips.push(task.assignees.map((a) => a.name).join(', '))
      if (this.round === 'where' && task.area) chips.push(task.area.name)
      return chips.filter(Boolean)
    },

    cardClass(id, inTray) {
      return [
        'grid cursor-grab select-none gap-1 rounded-md border bg-card text-left outline-none md:touch-none',
        inTray ? 'p-2.5 text-[13px] max-md:w-[78%] max-md:shrink-0' : 'p-2 text-[12.5px]',
        this.session.selected === id ? 'border-primary ring-2 ring-primary/25' : 'hover:border-input',
        this.drag?.on && this.drag.id === id ? 'opacity-40' : '',
      ]
    },

    selectCard(id) {
      if (this.justDragged) return
      this.session = { ...this.session, selected: id }
    },

    place(id, columnId) {
      this.setSession(placeCard(this.session, id, columnId, this.columnIds))
    },

    dropOnColumn(columnId) {
      if (this.justDragged || !this.session.selected) return
      this.place(this.session.selected, columnId)
    },

    undo() {
      this.setSession(undoLast(this.session))
    },

    goTo(index) {
      this.setSession(goToRound(this.session, index))
    },

    next() {
      this.setSession(advance(this.session))
    },

    back() {
      this.session = { ...this.session, finished: false }
    },

    async suggest() {
      const ids = this.left
      if (!ids.length) return
      const request = ++this.suggestRequest
      const round = this.round
      const { priority, start } = this.session.decisions
      this.suggesting = true
      try {
        const response = await $fetch('/api/tasks/sort-suggestions', {
          method: 'POST',
          body: {
            projectId: this.projectId,
            round,
            today: todayInZone(),
            tasks: ids.map((id) => ({
              id,
              ...(priority[id] ? { priority: priority[id] } : {}),
              ...(start[id] ? { start: start[id] } : {}),
            })),
          },
        })
        if (request !== this.suggestRequest || round !== this.round) return
        const map = {}
        for (const suggestion of response?.data?.suggestions || []) {
          if (this.columnIds.includes(suggestion.column)) map[suggestion.taskId] = suggestion
        }
        this.suggestions = map
        this.suggestSource = response?.data?.source || 'rules'
      } catch (err) {
        if (request === this.suggestRequest) toast.error(apiErrorMessage(err, 'Could not suggest a sort'))
      } finally {
        if (request === this.suggestRequest) this.suggesting = false
      }
    },

    acceptSuggestions() {
      const placements = this.acceptable.map((id) => ({ taskId: id, columnId: this.suggestions[id].column }))
      this.setSession(placeCards(this.session, placements, this.columnIds))
      this.suggestions = {}
    },

    async apply() {
      const changes = this.changes
      const reviewed = this.reviewed
      if ((!changes.length && !reviewed.length) || this.applying) return
      const body = sortBulkBody(this.projectId, changes)
      this.$emit('finish', { changes, items: body.items, reviewed })
      if (!this.applyChanges) return
      this.applying = true
      this.applyError = null
      // Unchanged tasks are marked beside the changes: if the changes fail, they are still sorted.
      const marking = reviewed.length
        ? $fetch(`/api/tasks/projects/${this.projectId}/sort/reviewed`, {
            method: 'POST',
            body: { taskIds: reviewed },
          }).then((response) => {
            this.marked = [...this.marked, ...reviewed]
            return response?.data?.marked?.length ?? 0
          })
        : Promise.resolve(0)
      const changing = changes.length
        ? $fetch('/api/tasks/bulk', { method: 'POST', body })
        : Promise.resolve({ data: {} })
      const [markedResult, changedResult] = await Promise.allSettled([marking, changing])
      const markedCount = markedResult.status === 'fulfilled' ? markedResult.value : 0
      try {
        if (markedResult.status === 'rejected') throw markedResult.reason
        if (changedResult.status === 'rejected') throw changedResult.reason
        const data = changedResult.value?.data || {}
        const failures = {}
        for (const result of data.results || []) {
          if (!result.ok) failures[result.taskId] = result.error?.message || 'Could not be changed'
        }
        this.failures = failures
        this.$emit('applied', {
          changes,
          results: data.results || [],
          succeeded: data.succeeded || 0,
          failed: data.failed || 0,
          reviewed: markedCount,
        })
        if (data.failed) {
          // The changed tasks are done; the failed ones stay listed to try again.
          const ok = new Set((data.results || []).filter((r) => r.ok).map((r) => r.taskId))
          // Changed ones are not "kept as they were" on a retry.
          this.marked = [...this.marked, ...ok]
          this.tasks = this.tasks.map((task) => (ok.has(task.id) ? { ...task, ...this.patched(task, changes) } : task))
          this.applyError = `${data.failed} of ${changes.length} could not be changed.`
        }
      } catch (err) {
        this.applyError = apiErrorMessage(err, 'Could not apply the changes')
        // Something was written (tasks marked as sorted): the host refreshes its counts.
        if (markedCount) {
          this.$emit('applied', { changes, results: [], succeeded: 0, failed: changes.length, reviewed: markedCount })
        }
      } finally {
        this.applying = false
      }
    },

    /** A task as it is after its change was applied, so the review lists only what is still to do. */
    patched(task, changes) {
      const change = changes.find((c) => c.taskId === task.id)
      if (!change) return {}
      const { patch } = change
      return {
        ...(patch.priority ? { priority: patch.priority } : {}),
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.assigneeIds
          ? {
              assignees: patch.assigneeIds.map((userId) => ({
                id: userId,
                name: this.people.find((p) => p.userId === userId)?.name || '',
                image: null,
              })),
            }
          : {}),
      }
    },

    onKeydown(event) {
      if (!this.session || this.loading) {
        if (event.key === 'Escape') {
          event.stopPropagation()
          this.$emit('close')
        }
        return
      }
      const target = event.target
      if (target?.matches?.('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        // Applying: the result still has to reach the page.
        if (!this.applying) this.$emit('close')
        return
      }
      if (event.key === 'Tab' || event.metaKey || event.ctrlKey || event.altKey) return
      // Everything else belongs to the sort view, not the page behind it.
      event.stopPropagation()
      if (this.session.finished || !this.tasks.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        this.setSession(stepSelection(this.session, event.key === 'ArrowDown' ? 1 : -1))
        return
      }
      if (event.key === 'Enter') {
        // Enter on a focused button presses it; otherwise it moves on once the round is done.
        if (target?.closest?.('button')) return
        event.preventDefault()
        if (!this.left.length) this.next()
        return
      }
      if (event.key.toLowerCase() === 'z') {
        event.preventDefault()
        this.undo()
        return
      }
      const column = columnForKey(this.columns, event.key)
      if (column && this.session.selected) {
        event.preventDefault()
        this.place(this.session.selected, column.id)
      }
    },

    onPointerDown(event, id) {
      if (event.button !== 0 || this.session.finished) return
      this.drag = { id, x: event.clientX, y: event.clientY, el: event.currentTarget, on: false, ghost: null }
    },

    onPointerMove(event) {
      const drag = this.drag
      if (!drag) return
      if (!drag.on) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD_PX) return
        // Touch screens scroll the tray instead; they place by tapping.
        if (event.pointerType === 'touch') {
          this.drag = null
          return
        }
        drag.on = true
        const ghost = drag.el.cloneNode(true)
        ghost.removeAttribute('data-testid')
        Object.assign(ghost.style, {
          position: 'fixed',
          zIndex: '60',
          pointerEvents: 'none',
          width: `${Math.min(drag.el.offsetWidth, 260)}px`,
          opacity: '0.95',
          transform: 'rotate(-2deg)',
          boxShadow: '0 12px 30px rgb(0 0 0 / 0.2)',
        })
        document.body.appendChild(ghost)
        drag.ghost = ghost
        this.session = { ...this.session, selected: drag.id }
      }
      drag.ghost.style.left = `${event.clientX - 24}px`
      drag.ghost.style.top = `${event.clientY - 16}px`
      this.overColumn = this.columnAt(event.clientX, event.clientY)
    },

    onPointerUp(event) {
      const drag = this.drag
      if (!drag) return
      this.drag = null
      if (!drag.on) return
      drag.ghost?.remove()
      const column = this.columnAt(event.clientX, event.clientY)
      this.overColumn = null
      // The click that follows a drag must not select or place anything.
      this.justDragged = true
      setTimeout(() => (this.justDragged = false), 0)
      if (column) this.place(drag.id, column)
    },

    cancelDrag() {
      this.drag?.ghost?.remove()
      this.drag = null
      this.overColumn = null
    },

    columnAt(x, y) {
      const el = document.elementFromPoint(x, y)
      const column = el?.closest?.('[data-sort-col]')
      return column && this.$el.contains(column) ? column.getAttribute('data-sort-col') : null
    },
  },
}
</script>
