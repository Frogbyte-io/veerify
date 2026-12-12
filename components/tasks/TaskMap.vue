<template>
  <div ref="root" class="grid rounded-lg border bg-card" data-testid="task-map">
    <!-- No single project: pick one (a map is one project's goals and parts). -->
    <div v-if="!projectId" class="grid">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2.5 text-[13px]">
        <b>Map</b>
        <span class="text-muted-foreground">Pick a project to see its epics by area and how the tasks connect.</span>
      </div>
      <div class="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-1.5 p-3" data-testid="task-map-projects">
        <button
          v-for="project in projects"
          :key="project.id"
          type="button"
          class="rounded-[7px] border px-2.5 py-2 text-left text-sm hover:border-primary"
          :data-testid="`task-map-project-${project.id}`"
          @click="$emit('select-project', project.id)"
        >
          {{ project.name }}
        </button>
        <p v-if="!projects.length" class="text-sm text-muted-foreground">No projects with Tasks yet.</p>
      </div>
    </div>

    <div v-else class="grid min-w-0">
      <div class="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b px-3 py-2.5 text-[13px]">
        <nav class="flex flex-wrap items-center gap-1" aria-label="Map" data-testid="task-map-breadcrumb">
          <button
            v-if="epicRef"
            type="button"
            class="rounded px-1 py-0.5 text-primary hover:underline"
            data-testid="task-map-up"
            @click="$emit('update:epic-ref', '')"
          >
            {{ projectName }}
          </button>
          <Icon v-if="epicRef" name="lucide:chevron-right" class="h-3.5 w-3.5 text-muted-foreground" />
          <b class="px-1" data-testid="task-map-title">{{ epicRef ? epicTitle : projectName }}</b>
          <span v-if="!epicRef" class="text-muted-foreground">· epics by area</span>
          <!-- Stage 12J: the epic itself (description, progress, comments) in the pane. -->
          <button
            v-if="epicRef && epicData?.epic?.key"
            type="button"
            class="rounded px-1 py-0.5 text-xs text-primary hover:underline"
            data-testid="task-map-open-epic"
            @click="$emit('open-epic', { key: epicData.epic.key, projectId })"
          >
            Open epic
          </button>
        </nav>
        <div
          class="ml-auto flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground"
          data-testid="task-map-legend"
        >
          <template v-if="epicRef">
            <span v-for="state in legendStates" :key="state" class="inline-flex items-center gap-1.5">
              <span class="h-3 w-3 rounded-[3px] border" :class="stateClass(state)" />{{ stateLabels[state] }}
            </span>
          </template>
          <template v-else>
            <span class="inline-flex items-center gap-1.5">
              <svg width="26" height="8" aria-hidden="true">
                <path d="M0 4h26" stroke="var(--muted-foreground)" stroke-dasharray="4 4" stroke-width="1.5" />
              </svg>
              suggested order
            </span>
            <span class="max-sm:hidden">Click an epic to see its tasks</span>
          </template>
          <span
            v-if="drawnProposedEdges.length"
            class="inline-flex items-center gap-1.5"
            data-testid="task-map-proposed-legend"
          >
            <svg width="26" height="8" aria-hidden="true">
              <path d="M0 4h26" stroke="var(--primary)" stroke-dasharray="5 4" stroke-width="2" />
            </svg>
            suggested
          </span>
          <!-- Stage 12I: suggestions for the project's structure, in a panel next to the map. -->
          <Button
            v-if="planEnabled"
            variant="outline"
            size="sm"
            class="h-7 px-2 text-xs"
            :aria-pressed="planOpen"
            data-testid="task-map-plan"
            @click="$emit('plan')"
          >
            <Icon name="lucide:sparkles" class="mr-1 h-3.5 w-3.5 text-primary" />
            Plan with AI
          </Button>
        </div>
      </div>

      <div v-if="loading" class="space-y-2 p-3" data-testid="task-map-loading">
        <Skeleton v-for="n in 3" :key="n" class="h-16 w-full" />
      </div>
      <div v-else-if="error" class="px-4 py-8 text-center" data-testid="task-map-error">
        <p class="mb-3 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load()">Retry</Button>
      </div>

      <!-- Project map: open epics in area lanes. -->
      <div v-else-if="!epicRef && projectData" class="min-w-0">
        <div
          v-if="!projectLayout.nodes.length"
          class="px-4 py-8 text-center text-sm text-muted-foreground"
          data-testid="task-map-empty"
        >
          No open epics yet. Create epics and give them an area to see them here.
        </div>
        <TaskMapCanvas
          v-else
          :layout="projectLayout"
          :edges="projectEdges"
          :node-class-of="projectNodeClass"
          @open="openTile"
        >
          <template #node="{ node, titleLines }">
            <template v-if="node.item.kind === 'epic'">
              <span
                class="shrink-0 break-words font-semibold leading-[15px]"
                :class="clampClass(titleLines)"
                :title="node.item.epic.title"
                >{{ node.item.epic.title }}</span
              >
              <span class="h-1 shrink-0 overflow-hidden rounded-full bg-muted">
                <span
                  class="block h-full bg-primary"
                  :style="{ width: `${percent(node.item.done, node.item.total)}%` }"
                />
              </span>
              <span
                class="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] leading-[15px] text-muted-foreground"
              >
                <span class="shrink-0 font-mono">{{ node.item.epic.key }}</span>
                <span class="shrink-0">{{ node.item.done }}/{{ node.item.total }}</span>
                <span v-if="node.item.parentTitle" class="min-w-0 truncate">· in {{ node.item.parentTitle }}</span>
              </span>
            </template>
            <template v-else>
              <span class="shrink-0 font-semibold leading-[15px]">No epic yet</span>
              <span class="mt-auto whitespace-nowrap text-[11px] leading-[15px] text-muted-foreground">{{
                looseText(node.item.open)
              }}</span>
            </template>
          </template>
        </TaskMapCanvas>
        <p
          v-if="!projectData.areas.length"
          class="border-t px-3 py-2.5 text-xs text-muted-foreground"
          data-testid="task-map-no-areas"
        >
          This project has no areas yet, so every epic is in one lane.
          <NuxtLink
            v-if="canManage"
            :to="{ path: '/tasks/settings', query: { project: projectId, tab: 'areas' } }"
            class="font-medium text-primary hover:underline"
            >Add areas</NuxtLink
          >
        </p>
      </div>

      <!-- Epic map: its tasks by dependency depth, and the ones not connected yet. -->
      <div v-else-if="epicRef && epicData" class="min-w-0">
        <div
          v-if="!epicLayout.nodes.length && !epicLayout.tray.length"
          class="px-4 py-8 text-center text-sm text-muted-foreground"
          data-testid="task-map-empty"
        >
          No tasks in this epic yet.
        </div>
        <TaskMapCanvas
          v-if="epicLayout.nodes.length"
          :layout="epicLayout"
          :edges="epicEdges"
          :proposed-edges="drawnProposedEdges"
          :node-class-of="taskNodeClass"
          :linkable="!linking"
          @open="(node) => $emit('open', node.item)"
          @link="link"
        >
          <template #node="{ node, titleLines }">
            <span
              class="shrink-0 break-words font-semibold leading-[15px]"
              :class="clampClass(titleLines)"
              :title="node.item.title"
              >{{ node.item.title }}</span
            >
            <span
              class="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] leading-[15px] text-muted-foreground"
            >
              <span class="shrink-0 font-mono">{{ node.item.key }}</span>
              <span class="min-w-0 truncate">{{
                node.item.external ? 'other epic' : stateLabels[stateOf(node.item)]
              }}</span>
            </span>
          </template>
        </TaskMapCanvas>
        <div v-if="epicLayout.tray.length" class="grid gap-2 border-t p-3" data-testid="task-map-tray">
          <div class="flex flex-wrap items-baseline gap-2 text-[12.5px]">
            <b>Not connected yet</b>
            <span class="text-muted-foreground">
              {{ trayText }}
              <span class="max-sm:hidden"
                >Open one and add what it needs, or drag one task onto the task that needs it.</span
              >
              <span class="sm:hidden">Open one and use Needs to connect it.</span>
            </span>
          </div>
          <div class="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-1.5">
            <button
              v-for="task in epicLayout.tray"
              :key="task.id"
              type="button"
              class="grid gap-[3px] rounded-[7px] border bg-card px-2 py-1.5 text-left text-xs hover:border-primary"
              :class="stateClass(stateOf(task))"
              :data-map-node="task.id"
              :data-testid="`task-map-tray-${task.key}`"
              @pointerdown="startTrayDrag(task, $event)"
              @click="openTray(task)"
            >
              <span class="line-clamp-2 break-words font-semibold leading-[15px]" :title="task.title">{{
                task.title
              }}</span>
              <span class="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground">
                <span class="shrink-0 font-mono">{{ task.key }}</span>
                <span class="min-w-0 truncate">{{ stateLabels[stateOf(task)] }}</span>
              </span>
            </button>
          </div>
        </div>
        <p v-if="epicData.truncated" class="border-t px-3 py-2 text-xs text-muted-foreground">
          Showing the first 300 tasks of this epic.
        </p>
      </div>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import {
  layoutEpicMap,
  layoutProjectMap,
  MAP_COMPACT_GUTTER,
  MAP_GUTTER,
  MAP_NODE_STATE_LABELS,
  mapNodeState,
  NO_AREA_LANE,
} from '~/lib/task-map'

/** Below this width (px) the map uses the compact lane gutter. */
const COMPACT_BELOW = 560

const STATE_CLASSES = {
  done: 'border-task-closed/40 bg-muted/60',
  progress: 'border-task-progress bg-task-progress/10',
  waiting: 'border-task-waiting bg-task-waiting-soft',
  ready: 'border-primary bg-primary-soft',
  blocked: 'border-dashed',
  idle: '',
}

/**
 * The Map layout of the Tasks page (Stage 12G). Without one project: a project picker. A project: its open epics in
 * area lanes with progress, dashed arrows for the suggested order (tasks of one epic need tasks of another); a click
 * opens the epic's map (`epicRef`, kept in the URL by the page). An epic: its tasks (and its child epics') in columns
 * by dependency depth, solid arrows, status colours, linked tasks of other epics dotted, a "Not connected yet" tray.
 * Dragging a task onto another (mouse or pen) makes the second need the first, through 12A's route; a click opens the
 * task panel (`open`). `proposedEdges` (12I) are drawn on top, dashed in the primary colour.
 */
export default {
  name: 'TaskMap',
  props: {
    /** One project (or No project); empty shows the picker. */
    projectId: { type: String, default: '' },
    projects: { type: Array, default: () => [] },
    /** An epic key or id: its map; empty: the project map. */
    epicRef: { type: String, default: '' },
    /** Bumped by the page on realtime changes: read again. */
    refreshToken: { type: Number, default: 0 },
    /** Whether the viewer manages the project's Tasks settings (the "Add areas" link). */
    canManage: { type: Boolean, default: false },
    /** Stage 12I hook: task-id pairs `{ from, to }` (to needs from) to draw as proposals. */
    proposedEdges: { type: Array, default: () => [] },
    /** Stage 12I: show the Plan with AI button (it emits `plan`), and whether its panel is open. */
    planEnabled: { type: Boolean, default: false },
    planOpen: { type: Boolean, default: false },
  },
  emits: ['update:epic-ref', 'select-project', 'open', 'plan', 'open-epic'],
  data() {
    return {
      loading: false,
      error: '',
      projectData: null,
      epicData: null,
      request: 0,
      linking: false,
      // A drag from the tray (it is outside the canvas): the next click is not an open.
      trayDrag: null,
      stateLabels: MAP_NODE_STATE_LABELS,
      legendStates: ['ready', 'progress', 'blocked', 'waiting', 'done'],
      width: 0,
      resizeObserver: null,
    }
  },
  computed: {
    /** A narrow map (phones, a squeezed column) gives the lane names less room. */
    gutter() {
      return this.width && this.width < COMPACT_BELOW ? MAP_COMPACT_GUTTER : MAP_GUTTER
    },
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}`
    },
    projectName() {
      return this.projects.find((project) => project.id === this.projectId)?.name || 'Project'
    },
    epicTitle() {
      return this.epicData?.epic?.title || this.epicRef
    },
    projectLayout() {
      return layoutProjectMap({
        ...(this.projectData || { areas: [], epics: [], edges: [], loose: [] }),
        gutter: this.gutter,
      })
    },
    projectEdges() {
      return (this.projectData?.edges || []).map((edge) => ({ from: edge.from, to: edge.to, kind: 'suggested' }))
    },
    epicLayout() {
      const data = this.epicData || { areas: [], tasks: [], external: [], edges: [] }
      // Proposed links (12I) place their tasks too, so a suggestion between two tasks of the tray can be drawn.
      return layoutEpicMap({ ...data, edges: [...data.edges, ...this.proposedEdges], gutter: this.gutter })
    },
    epicEdges() {
      const byId = new Map(this.epicLayout.nodes.map((node) => [node.id, node.item]))
      // The real links only, once each (the layout's edges also hold the proposed ones, drawn separately).
      const ids = new Set(this.epicLayout.nodes.map((node) => node.id))
      return (this.epicData?.edges || [])
        .filter((edge) => ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to)
        .map((edge) => ({
          ...edge,
          kind: byId.get(edge.from)?.status === 'done' ? 'done' : 'open',
        }))
    },
    realEdgeKeys() {
      return new Set((this.epicData?.edges || []).map((edge) => `${edge.from}>${edge.to}`))
    },
    /** Proposed links this map draws: on an epic map, between two of its tasks, not already a link. */
    drawnProposedEdges() {
      if (!this.epicRef || !this.proposedEdges.length) return []
      const ids = new Set(this.epicLayout.nodes.map((node) => node.id))
      return this.proposedEdges.filter(
        (edge) => ids.has(edge.from) && ids.has(edge.to) && !this.realEdgeKeys.has(`${edge.from}>${edge.to}`)
      )
    },
    trayText() {
      const n = this.epicLayout.tray.length
      return n === 1 ? '1 task.' : `${n} tasks.`
    },
  },
  watch: {
    projectId() {
      this.projectData = null
      this.epicData = null
      this.load()
    },
    epicRef() {
      this.load()
    },
    refreshToken() {
      this.load({ quiet: true })
    },
  },
  mounted() {
    this.load()
    this.width = this.$refs.root?.clientWidth || 0
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => (this.width = this.$refs.root?.clientWidth || 0))
      this.resizeObserver.observe(this.$refs.root)
    }
  },
  beforeUnmount() {
    this.resizeObserver?.disconnect()
  },
  methods: {
    percent(done, total) {
      return total ? Math.round((100 * done) / total) : 0
    },
    clampClass(lines) {
      return lines === 1 ? 'line-clamp-1' : 'line-clamp-2'
    },
    looseText(open) {
      return open === 1 ? '1 open task' : `${open} open tasks`
    },
    stateOf(task) {
      return mapNodeState(task.status, task.readiness)
    },
    stateClass(state) {
      return STATE_CLASSES[state] || ''
    },
    projectNodeClass(node) {
      return node.item.kind === 'loose' ? 'border-dashed bg-transparent' : ''
    },
    taskNodeClass(node) {
      return [this.stateClass(this.stateOf(node.item)), node.item.external ? 'border-dotted opacity-75' : ''].join(' ')
    },
    async load({ quiet = false } = {}) {
      if (!this.projectId) return
      const request = ++this.request
      const epicRef = this.epicRef
      if (!quiet) {
        this.loading = true
        this.error = ''
      }
      try {
        if (epicRef) {
          const response = await $fetch(`${this.api}/epics/${encodeURIComponent(epicRef)}/map`)
          if (request !== this.request) return
          this.epicData = response.data
        } else {
          const response = await $fetch(`${this.api}/map`)
          if (request !== this.request) return
          this.projectData = response.data
        }
        this.error = ''
      } catch (err) {
        if (request !== this.request) return
        // An epic of another project (the project filter changed) or one deleted: back to the project map.
        if (epicRef && apiErrorStatus(err) === 404) {
          this.$emit('update:epic-ref', '')
          return
        }
        if (!quiet) this.error = apiErrorMessage(err, 'Could not load the map')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    openTile(node) {
      if (node.item.kind === 'epic') {
        this.$emit('update:epic-ref', node.item.epic.key)
        return
      }
      // "No epic yet": the list of exactly what the tile counted (open tasks of the project without an epic, in that
      // area), from All tasks so no other filter of the view applies.
      const area = node.item.areaId || NO_AREA_LANE
      this.$router.push({
        query: { view: 'all', project: this.projectId, layout: 'list', epic: 'none', area, status: 'open' },
      })
    },
    openTray(task) {
      if (this.trayDrag?.moved) return
      this.$emit('open', task)
    },
    /** The tray's tasks can be dragged onto a task on the canvas too (mouse or pen). */
    startTrayDrag(task, event) {
      if (event.pointerType === 'touch' || event.button !== 0 || this.linking) return
      this.trayDrag = { id: task.id, x: event.clientX, y: event.clientY, moved: false }
      const move = (e) => {
        if (Math.hypot(e.clientX - this.trayDrag.x, e.clientY - this.trayDrag.y) > 6) this.trayDrag.moved = true
      }
      const up = (e) => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        const drag = this.trayDrag
        setTimeout(() => (this.trayDrag = null), 0)
        if (!drag?.moved) return
        const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-map-node]')
        const target = hit?.getAttribute('data-map-node')
        if (target && target !== drag.id) this.link({ from: drag.id, to: target })
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    },
    nodeById(id) {
      const all = [...(this.epicData?.tasks || []), ...(this.epicData?.external || [])]
      return all.find((task) => task.id === id) || null
    },
    /** `to` needs `from` (12A's route on the needing task); a cycle or no access shows the server's reason. */
    async link({ from, to }) {
      const need = this.nodeById(from)
      const task = this.nodeById(to)
      if (!need || !task || this.linking) return
      const base = `/api/tasks/projects/${encodeURIComponent(task.projectId || 'personal')}/${encodeURIComponent(task.key)}/dependencies`
      this.linking = true
      try {
        const response = await $fetch(base, { method: 'POST', body: { needs: need.id } })
        const unchanged = response?.data?.outcome === 'unchanged'
        if (unchanged) toast(`${task.key} already needs ${need.key}`)
        else {
          toast.success(`${task.key} now needs ${need.key}`, {
            action: {
              label: 'Undo',
              onClick: () => void this.unlink(base, need),
            },
          })
        }
        await this.load({ quiet: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not link the tasks'))
      } finally {
        this.linking = false
      }
    },
    async unlink(base, need) {
      try {
        await $fetch(`${base}/${encodeURIComponent(need.id)}`, { method: 'DELETE', query: { direction: 'needs' } })
        await this.load({ quiet: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not undo the link'))
      }
    },
  },
}
</script>
