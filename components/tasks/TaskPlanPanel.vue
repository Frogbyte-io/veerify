<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="task-plan-panel">
    <header class="flex items-center gap-2 border-b px-3 py-2">
      <Icon name="lucide:sparkles" class="h-4 w-4 shrink-0 text-primary" />
      <!-- The project name gets its own line, so neither it nor the title is cut short; a long name has a tooltip. -->
      <div class="min-w-0 flex-1 leading-tight" data-testid="task-plan-title">
        <h2 class="truncate text-[13.5px] font-semibold">Plan suggestions</h2>
        <p class="truncate text-xs text-muted-foreground" :title="projectName" data-testid="task-plan-project">
          {{ projectName }}
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          title="Ask AI again"
          aria-label="Ask AI again"
          :disabled="generating || busy"
          data-testid="task-plan-ask"
          @click="generate()"
        >
          <Icon name="lucide:refresh-cw" class="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          aria-label="Close"
          data-testid="task-plan-close"
          @click="$emit('close')"
        >
          <Icon name="lucide:x" class="h-4 w-4" />
        </Button>
      </div>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div v-if="loading || generating" class="space-y-2" data-testid="task-plan-loading">
        <p v-if="generating" class="text-xs text-muted-foreground">Reading the project and thinking it through…</p>
        <Skeleton v-for="n in 4" :key="n" class="h-14 w-full" />
      </div>

      <!-- No workspace AI key: not an error, nothing to retry. Agents can still send suggestions. -->
      <div
        v-else-if="noKey && !proposals.length"
        class="space-y-3 px-1 py-6 text-center text-sm text-muted-foreground"
        data-testid="task-plan-no-key"
      >
        <Icon name="lucide:sparkles" class="mx-auto h-6 w-6 text-muted-foreground/70" />
        <p class="font-medium text-foreground">Plan with AI needs an AI key</p>
        <p class="text-[12.5px] leading-relaxed">
          It reads this project's tasks and epics and suggests dependencies, areas, epic moves, similar tasks, risks and
          missing tasks, each with a reason. Nothing changes until you apply it.
        </p>
        <Button v-if="canManageKeys" as-child size="sm" variant="outline">
          <NuxtLink :to="{ path: '/workspace', query: { tab: 'keys' } }" data-testid="task-plan-keys-link">
            <Icon name="lucide:key-round" class="mr-1.5 h-3.5 w-3.5" />
            Add an AI key
          </NuxtLink>
        </Button>
        <p v-else class="text-[12.5px]" data-testid="task-plan-keys-ask">
          A workspace owner or admin can add one in Workspace settings → AI &amp; API keys.
        </p>
        <p class="text-xs">Agents connected over MCP can send suggestions to this list without a key.</p>
      </div>

      <div v-else-if="error" class="space-y-3 py-4 text-center" data-testid="task-plan-error">
        <p class="text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" data-testid="task-plan-retry" @click="retry">Retry</Button>
      </div>

      <div
        v-else-if="!current"
        class="space-y-3 py-6 text-center text-sm text-muted-foreground"
        data-testid="task-plan-empty"
      >
        <p>{{ info || 'No open suggestions for this project.' }}</p>
        <p class="text-xs">Agents connected over MCP can send suggestions to this list too.</p>
        <Button size="sm" variant="outline" data-testid="task-plan-empty-ask" @click="generate()">
          <Icon name="lucide:sparkles" class="mr-1.5 h-3.5 w-3.5" />
          Ask AI for suggestions
        </Button>
      </div>

      <div v-else class="grid gap-3">
        <div
          class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
          data-testid="task-plan-source"
        >
          <Icon :name="current.source === 'ai' ? 'lucide:sparkles' : 'lucide:bot'" class="h-3.5 w-3.5" />
          <span>{{ sourceText(current) }}</span>
          <select
            v-if="proposals.length > 1"
            class="ml-auto h-6 rounded border bg-background px-1 text-xs text-foreground"
            aria-label="Suggestion list"
            data-testid="task-plan-switch"
            :disabled="busy"
            :value="current.id"
            @change="selectedId = $event.target.value"
          >
            <option v-for="proposal in proposals" :key="proposal.id" :value="proposal.id">
              {{ proposal.source === 'ai' ? 'AI' : 'Agent' }} · {{ age(proposal.createdAt) }}
            </option>
          </select>
        </div>
        <p v-if="current.summary" class="text-[12.5px]" data-testid="task-plan-summary">{{ current.summary }}</p>
        <p class="text-[12.5px] text-muted-foreground">
          Ticked dependencies show on the epic map as dashed blue arrows until you apply them.
        </p>
        <p v-if="!groups.length" class="text-sm text-muted-foreground" data-testid="task-plan-done">
          All suggestions handled.
        </p>

        <section
          v-for="group in groups"
          :key="group.key"
          class="grid gap-1.5"
          :data-testid="`task-plan-group-${group.key}`"
        >
          <h3 class="flex items-baseline gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {{ group.label }}<span class="font-normal">{{ group.changes.length }}</span>
          </h3>
          <div
            v-for="change in group.changes"
            :key="change.id"
            class="grid grid-cols-[auto_1fr_auto] items-start gap-x-2 gap-y-1 rounded-md border px-2.5 py-2 text-[13px]"
            :class="change.stale ? 'opacity-60' : ''"
            :data-testid="`task-plan-change-${change.id}`"
          >
            <Checkbox
              v-if="actionable(change)"
              class="mt-0.5"
              :model-value="isTicked(change)"
              :disabled="change.stale || busy"
              :aria-label="`Apply: ${plainText(change)}`"
              :data-testid="`task-plan-tick-${change.id}`"
              @update:model-value="toggle(change)"
            />
            <Icon v-else :name="kindIcon(change.kind)" class="mt-0.5 h-4 w-4 text-muted-foreground" />

            <span class="min-w-0 leading-snug">
              <template v-if="change.kind === 'add_dependency' || change.kind === 'remove_dependency'">
                <TaskPlanTaskRef :task="change.task" @open="openTask" />
                <b>{{ change.kind === 'add_dependency' ? ' needs ' : ' no longer needs ' }}</b>
                <TaskPlanTaskRef :task="change.needs" @open="openTask" />
              </template>
              <template v-else-if="change.kind === 'set_area'">
                <TaskPlanTaskRef v-if="change.taskId" :task="change.task" @open="openTask" />
                <b v-else>{{ change.epic?.title || 'Epic gone' }}</b>
                : area <b>{{ change.area?.name || (change.areaId ? 'gone' : 'none') }}</b>
              </template>
              <template v-else-if="change.kind === 'set_parent_epic'">
                <template v-if="change.taskId">
                  Move <TaskPlanTaskRef :task="change.task" @open="openTask" /> into
                </template>
                <template v-else>
                  Put <b>{{ change.epic?.title || 'Epic gone' }}</b> inside
                </template>
                <b>{{ change.parent?.title || (change.parentEpicId ? 'an epic that is gone' : 'no epic') }}</b>
              </template>
              <template v-else-if="change.kind === 'similar_tasks'">
                <TaskPlanTaskRef :task="change.task" @open="openTask" />
                <b> looks like </b>
                <TaskPlanTaskRef :task="change.other" @open="openTask" />
              </template>
              <template v-else-if="change.kind === 'risk'">
                <TaskPlanTaskRef :task="change.task" @open="openTask" />: {{ change.text }}
              </template>
              <template v-else-if="change.kind === 'missing_tasks'">
                <b>{{ change.epic?.title || 'Epic gone' }}</b> is missing:
                <span class="mt-1 flex flex-wrap gap-1">
                  <button
                    v-for="title in change.titles"
                    :key="title"
                    type="button"
                    class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs hover:border-primary"
                    :disabled="change.stale"
                    :data-testid="`task-plan-missing-${change.id}`"
                    @click="$emit('new-task', { epicId: change.epicId, title })"
                  >
                    <Icon name="lucide:plus" class="h-3 w-3" />{{ title }}
                  </button>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 rounded border border-dashed px-1.5 py-0.5 text-xs text-primary hover:border-primary"
                    :disabled="change.stale"
                    :data-testid="`task-plan-missing-library-${change.id}`"
                    @click="$emit('from-library', { epicId: change.epicId, titles: change.titles })"
                  >
                    <Icon name="lucide:library" class="h-3 w-3" />From library
                  </button>
                </span>
              </template>
            </span>

            <span class="flex items-center gap-0.5">
              <button
                type="button"
                class="rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary-soft"
                :data-testid="`task-plan-show-${change.id}`"
                @click="show(change)"
              >
                Show
              </button>
              <button
                v-if="!actionable(change)"
                type="button"
                class="rounded p-0.5 text-muted-foreground hover:text-foreground"
                aria-label="Dismiss"
                :disabled="busy"
                :data-testid="`task-plan-dismiss-${change.id}`"
                @click="dismiss([change.id])"
              >
                <Icon name="lucide:x" class="h-3.5 w-3.5" />
              </button>
            </span>

            <span class="col-span-2 col-start-2 text-xs text-muted-foreground">{{ change.reason }}</span>
            <span v-if="change.stale" class="col-span-2 col-start-2 text-xs text-muted-foreground">
              A task or epic it names is gone.
            </span>
            <span
              v-else-if="change.error"
              class="col-span-2 col-start-2 text-xs text-destructive"
              :data-testid="`task-plan-error-${change.id}`"
              >{{ change.error }}</span
            >
          </div>
        </section>
      </div>
    </div>

    <footer
      v-if="current && !loading && !generating && !error"
      class="flex items-center justify-between gap-2 border-t px-3 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))]"
    >
      <span class="text-xs text-muted-foreground" data-testid="task-plan-count">{{ tickedIds.length }} selected</span>
      <span class="flex gap-1.5">
        <Button variant="outline" size="sm" :disabled="busy" data-testid="task-plan-dismiss" @click="dismiss()">
          Dismiss
        </Button>
        <Button size="sm" :disabled="!tickedIds.length || busy" data-testid="task-plan-apply" @click="apply">
          {{ applying ? 'Applying…' : `Apply ${tickedIds.length}` }}
        </Button>
      </span>
    </footer>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorDetails, apiErrorMessage } from '~/lib/api-error'
import { loadActiveProject } from '~/lib/active-project'
import { groupPlanChanges, isActionablePlanKind, planAge, planChangeEpicKey, proposedPlanEdges } from '~/lib/task-plan'

const KIND_ICONS = {
  similar_tasks: 'lucide:copy',
  risk: 'lucide:triangle-alert',
  missing_tasks: 'lucide:list-plus',
}

/**
 * Plan suggestions (Stage 12I) for one project: the open proposals (Plan with AI on the workspace key, or an agent over
 * MCP), grouped by kind, each with its reason. Actionable changes are ticked by default; ticked new dependencies are
 * drawn on the epic map (`edges`). Apply writes the ticked ones in one request; Dismiss closes the proposal. Opening
 * with no open proposal asks the AI at once. The page decides where it sits (docked next to the map, or a sheet).
 */
export default {
  name: 'TaskPlanPanel',
  props: {
    projectId: { type: String, required: true },
    projectName: { type: String, default: 'Project' },
    /** Opened by a click on Plan with AI: with nothing open, ask the AI once (never on a reload or a resize). */
    autoAsk: { type: Boolean, default: false },
  },
  emits: ['close', 'edges', 'show', 'open-task', 'new-task', 'from-library', 'applied', 'asked'],
  data() {
    return {
      proposals: [],
      selectedId: '',
      // Ticked by default: only the ones unticked are kept, per proposal and change.
      unticked: {},
      loading: true,
      generating: false,
      applying: false,
      dismissing: false,
      // The AI request in flight: aborted when the panel closes or the project changes (the server then stops too).
      generation: null,
      error: '',
      noKey: false,
      // Workspace owners and admins add AI keys (Workspace settings → AI & API keys).
      canManageKeys: false,
      info: '',
      unsubscribePlan: null,
      unregisterReconnect: null,
      reloadTimer: null,
      lastAction: 'load',
      request: 0,
    }
  },
  computed: {
    api() {
      return `/api/tasks/projects/${encodeURIComponent(this.projectId)}/plan-proposals`
    },
    /** Apply or Dismiss in flight: one write at a time, so an older answer never replaces a newer one. */
    busy() {
      return this.applying || this.dismissing
    },
    current() {
      return this.proposals.find((proposal) => proposal.id === this.selectedId) || this.proposals[0] || null
    },
    groups() {
      return this.current ? groupPlanChanges(this.current.changes) : []
    },
    tickedIds() {
      if (!this.current) return []
      return this.current.changes.filter((change) => change.state === 'open' && this.isTicked(change)).map((c) => c.id)
    },
    edges() {
      return this.current ? proposedPlanEdges(this.current.changes, this.tickedIds) : []
    },
  },
  watch: {
    edges: {
      immediate: true,
      handler(value) {
        this.$emit('edges', value)
      },
    },
    projectId() {
      clearTimeout(this.reloadTimer)
      this.proposals = []
      this.selectedId = ''
      this.info = ''
      this.noKey = false
      this.subscribe()
      this.load()
    },
  },
  mounted() {
    this.subscribe()
    // Events sent while the socket was down are lost: read again after a reconnect.
    if (this.$realtime?.onReconnect) this.unregisterReconnect = this.$realtime.onReconnect(() => this.scheduleRefresh())
    this.loadKeyRole()
    this.load()
  },
  beforeUnmount() {
    this.request++
    this.generation?.abort()
    this.unsubscribePlan?.()
    this.unregisterReconnect?.()
    clearTimeout(this.reloadTimer)
  },
  methods: {
    age(iso) {
      return planAge(iso)
    },
    sourceText(proposal) {
      const when = planAge(proposal.createdAt)
      if (proposal.source === 'ai') {
        const n = proposal.tasksRead
        return `AI (workspace key) read ${n} ${n === 1 ? 'task' : 'tasks'} · ${when}`
      }
      const who = proposal.createdBy?.name ? ` · ${proposal.createdBy.name}` : ''
      return `Agent via MCP${who} · ${when}`
    },
    actionable(change) {
      return isActionablePlanKind(change.kind)
    },
    kindIcon(kind) {
      return KIND_ICONS[kind] || 'lucide:info'
    },
    isTicked(change) {
      if (!this.actionable(change) || change.stale) return false
      return !this.unticked[`${this.current?.id}:${change.id}`]
    },
    toggle(change) {
      const key = `${this.current.id}:${change.id}`
      this.unticked = { ...this.unticked, [key]: !this.unticked[key] }
    },
    plainText(change) {
      const t = (ref) => ref?.key || '?'
      if (change.kind === 'add_dependency') return `${t(change.task)} needs ${t(change.needs)}`
      if (change.kind === 'remove_dependency') return `${t(change.task)} no longer needs ${t(change.needs)}`
      if (change.kind === 'set_area') return `area ${change.area?.name || 'none'}`
      return `move to ${change.parent?.title || 'no epic'}`
    },
    openTask(task) {
      // Every task a proposal names is in this project.
      if (task) this.$emit('open-task', { ...task, projectId: this.projectId })
    },
    show(change) {
      this.$emit('show', planChangeEpicKey(change) || '')
    },
    fail(err, fallback) {
      if (apiErrorDetails(err)?.reason === 'no_key') {
        // The calm "needs a key" state, not an error: retrying cannot help until someone adds one.
        this.noKey = true
        this.error = ''
        if (this.proposals.length) {
          toast.info('Plan with AI needs a workspace AI key (Workspace settings → AI & API keys)')
        }
        return
      }
      this.error = apiErrorMessage(err, fallback)
    },
    /** Workspace owners and admins get a link to add the key (read up front, so the no-key state never flips). */
    async loadKeyRole() {
      try {
        const context = await loadActiveProject()
        this.canManageKeys = ['owner', 'admin'].includes(context?.organization?.role || '')
      } catch {
        this.canManageKeys = false
      }
    },
    scheduleRefresh(delay = 400) {
      clearTimeout(this.reloadTimer)
      this.reloadTimer = setTimeout(() => this.refresh(), delay)
    },
    /**
     * `plan.changed` on the project channel (#289): a proposal was added, applied or dismissed, here or elsewhere.
     * Reads the open proposals again, quietly and debounced; never while this panel asks the AI or writes.
     */
    subscribe() {
      this.unsubscribePlan?.()
      this.unsubscribePlan = null
      const realtime = this.$realtime
      if (!import.meta.client || !realtime?.subscribe) return
      const projectId = this.projectId
      this.unsubscribePlan = realtime.subscribe(`project:${projectId}`, {
        onEvent: (envelope) => {
          if (envelope?.type !== 'plan.changed' || envelope.projectId !== projectId) return
          this.scheduleRefresh()
        },
        onSubscribeError: (reason) => console.warn(`Could not subscribe to plan updates: ${reason}`),
      })
    },
    async refresh() {
      if (this.loading || this.generating || this.busy) {
        // Try again once the panel's own request is done.
        this.scheduleRefresh(1000)
        return
      }
      const request = ++this.request
      try {
        const response = await $fetch(this.api, { query: { status: 'open' } })
        if (request !== this.request) return
        this.proposals = response?.data || []
        this.error = ''
        if (this.proposals.length) this.info = ''
      } catch {
        // A quiet refresh: the list on screen stays; the next event or Ask AI reads again.
      }
    },
    retry() {
      if (this.lastAction === 'generate') this.generate()
      else this.load()
    },
    async load() {
      const request = ++this.request
      // The newest request owns both flags: an older one in flight is dropped.
      this.generation?.abort()
      this.generating = false
      this.lastAction = 'load'
      this.loading = true
      this.error = ''
      this.noKey = false
      try {
        const response = await $fetch(this.api, { query: { status: 'open' } })
        if (request !== this.request) return
        this.proposals = response?.data || []
        this.loading = false
        // Nothing to review yet and Plan with AI was just clicked: ask, once.
        if (!this.proposals.length && this.autoAsk) {
          this.$emit('asked')
          await this.generate()
        }
      } catch (err) {
        if (request === this.request) this.fail(err, 'Could not load the suggestions')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async generate() {
      const request = ++this.request
      this.generation?.abort()
      const controller = new AbortController()
      this.generation = controller
      this.loading = false
      this.lastAction = 'generate'
      this.generating = true
      this.error = ''
      this.noKey = false
      this.info = ''
      try {
        const response = await $fetch(`${this.api}/generate`, { method: 'POST', signal: controller.signal })
        if (request !== this.request) return
        const { proposal, tasksRead } = response?.data || {}
        if (proposal) {
          // A new AI run replaces the open AI ones.
          this.proposals = [proposal, ...this.proposals.filter((item) => item.source !== 'ai')]
          this.selectedId = proposal.id
        } else {
          this.info = `The AI read ${tasksRead} ${tasksRead === 1 ? 'task' : 'tasks'} and had no suggestions.`
        }
      } catch (err) {
        if (request === this.request) this.fail(err, 'Could not get suggestions')
      } finally {
        if (request === this.request) this.generating = false
        if (this.generation === controller) this.generation = null
      }
    },
    replace(proposal) {
      if (proposal.status === 'open') {
        this.proposals = this.proposals.map((item) => (item.id === proposal.id ? proposal : item))
      } else {
        this.proposals = this.proposals.filter((item) => item.id !== proposal.id)
        if (this.selectedId === proposal.id) this.selectedId = ''
      }
    },
    async apply() {
      const proposal = this.current
      const ids = this.tickedIds
      if (!proposal || !ids.length || this.busy) return
      this.request++
      this.applying = true
      try {
        const response = await $fetch(`${this.api}/${encodeURIComponent(proposal.id)}/apply`, {
          method: 'POST',
          body: { changeIds: ids },
        })
        const { results, proposal: after } = response.data
        const applied = results.filter((result) => result.outcome === 'applied').length
        const refused = results.filter((result) => result.outcome === 'refused')
        if (refused.length) {
          toast.warning(
            `Applied ${applied} · ${refused.length} could not be applied${refused[0].error ? `: ${refused[0].error}` : ''}`
          )
        } else toast.success(applied === 1 ? 'Applied 1 change' : `Applied ${applied} changes`)
        this.replace(after)
        this.$emit('applied')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not apply the changes'))
      } finally {
        this.applying = false
      }
    },
    async dismiss(changeIds) {
      const proposal = this.current
      if (!proposal || this.busy) return
      this.request++
      this.dismissing = true
      try {
        const response = await $fetch(`${this.api}/${encodeURIComponent(proposal.id)}/dismiss`, {
          method: 'POST',
          body: changeIds ? { changeIds } : {},
        })
        this.replace(response.data)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not dismiss'))
      } finally {
        this.dismissing = false
      }
    },
  },
}
</script>
