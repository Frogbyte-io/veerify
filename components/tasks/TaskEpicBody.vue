<template>
  <div class="space-y-4" data-testid="epic-body">
    <div class="space-y-2">
      <!-- Status, lead, target and area as chips (Stage 12L's look); each opens its picker. -->
      <div class="flex flex-wrap items-center gap-1.5" data-testid="epic-chips">
        <TaskPropertyChip
          title="Status"
          hint="Change status"
          :aria-label="`Status: ${epic.status === 'closed' ? 'Closed' : 'Open'}. Change status`"
          :disabled="disabled || busy.status"
          testid="epic-chip-status"
        >
          <span
            class="h-2 w-2 shrink-0 rounded-full"
            :class="epic.status === 'closed' ? 'bg-muted-foreground' : 'bg-success'"
          />
          {{ epic.status === 'closed' ? 'Closed' : 'Open' }}
          <template #picker="{ close, phone }">
            <TaskFilterOptions
              :options="statusOptions"
              :value="epic.status"
              :fill="phone"
              testid="epic-chip-status"
              option-testid="epic-chip-status-"
              @choose="(status) => (close(), change({ status }, status === epic.status))"
            />
          </template>
        </TaskPropertyChip>

        <TaskPropertyChip
          title="Lead"
          :hint="epic.lead ? 'Change the lead' : 'Pick a lead'"
          :aria-label="epic.lead ? `Lead: ${epic.lead.name}. Change the lead` : 'No lead. Pick a lead'"
          :empty="!epic.lead"
          :disabled="disabled || busy.lead"
          width="w-64"
          testid="epic-chip-lead"
        >
          <template v-if="epic.lead">
            <Avatar class="h-5 w-5">
              <AvatarImage v-if="epic.lead.image" :src="epic.lead.image" :alt="epic.lead.name" />
              <AvatarFallback class="text-[9px]">{{ initials(epic.lead.name) }}</AvatarFallback>
            </Avatar>
            <span class="truncate">{{ epic.lead.name }}</span>
          </template>
          <template v-else><Icon name="lucide:plus" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Lead</template>
          <template #picker="{ close, phone }">
            <TaskFilterOptions
              :options="leadOptions"
              :value="epic.leadUserId || 'none'"
              searchable
              :fill="phone"
              testid="epic-chip-lead"
              option-testid="epic-chip-lead-"
              @choose="(id) => (close(), pickLead(id))"
            />
          </template>
        </TaskPropertyChip>

        <TaskPropertyChip
          title="Target date"
          :hint="epic.targetDate ? 'Change the target date' : 'Set a target date'"
          :aria-label="epic.targetDate ? `Target ${epic.targetDate}. Change it` : 'No target date. Set one'"
          :empty="!epic.targetDate"
          :disabled="disabled || busy.target"
          width="w-64"
          testid="epic-chip-target"
          @open="targetDraft = epic.targetDate || ''"
        >
          <Icon name="lucide:calendar" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span v-if="epic.targetDate" class="truncate">Target {{ shortDate(epic.targetDate) }}</span>
          <span v-else>Target date</span>
          <template #picker="{ close }">
            <div class="space-y-3 p-3">
              <form class="flex gap-1.5" @submit.prevent="pickTarget(targetDraft) && close()">
                <input
                  v-model="targetDraft"
                  type="date"
                  aria-label="Target date"
                  class="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
                  data-testid="epic-target-input"
                />
                <Button
                  type="submit"
                  size="sm"
                  class="h-9 sm:h-8"
                  :disabled="!validTarget || targetDraft === epic.targetDate"
                  data-testid="epic-target-set"
                  >Set</Button
                >
              </form>
              <Button
                v-if="epic.targetDate"
                variant="ghost"
                size="sm"
                class="w-full justify-start text-muted-foreground"
                data-testid="epic-target-clear"
                @click="pickTarget('') && close()"
              >
                <Icon name="lucide:x" class="mr-1.5 h-3.5 w-3.5" />Clear the target date
              </Button>
            </div>
          </template>
        </TaskPropertyChip>

        <TaskPropertyChip
          v-if="areas.length || epic.area"
          title="Area"
          hint="Change the area"
          :aria-label="`Area: ${areaText}. Change the area`"
          :empty="!epic.area"
          :disabled="disabled || busy.area"
          width="w-64"
          testid="epic-chip-area"
        >
          <template v-if="epic.area">
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: areaColor(epic.area.color) }" />
            <span class="truncate">{{ areaText }}</span>
          </template>
          <template v-else><Icon name="lucide:plus" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Area</template>
          <template #picker="{ close, phone }">
            <TaskFilterOptions
              :options="areaOptions"
              :value="epic.areaId || 'none'"
              :fill="phone"
              testid="epic-chip-area"
              option-testid="epic-chip-area-"
              @choose="(id) => (close(), pickArea(id))"
            />
          </template>
        </TaskPropertyChip>
      </div>

      <!-- Inside <parent> · N epics inside · + Parent -->
      <div
        class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground"
        data-testid="epic-context"
      >
        <template v-if="epic.parent">
          <span>Inside</span>
          <button
            type="button"
            :class="linkClass"
            data-testid="epic-parent-link"
            @click="$emit('open-epic', epic.parent)"
          >
            {{ epic.parent.title }}
          </button>
        </template>
        <span v-if="epic.parent && epic.children.length" aria-hidden="true">·</span>
        <button
          v-if="epic.children.length"
          type="button"
          :class="linkClass"
          data-testid="epic-children-link"
          @click="scrollToChildren"
        >
          {{ epic.children.length }} {{ epic.children.length === 1 ? 'epic' : 'epics' }} inside
        </button>
        <span v-if="(epic.parent || epic.children.length) && !epic.children.length" aria-hidden="true">·</span>
        <TaskPropertyChip
          v-if="!epic.children.length"
          variant="link"
          title="Parent epic"
          :hint="epic.parent ? 'Move it to another epic' : 'Put it inside another epic'"
          :aria-label="epic.parent ? 'Change the parent epic' : 'No parent. Put it inside another epic'"
          :empty="!epic.parent"
          :disabled="disabled || busy.parent"
          width="w-72"
          testid="epic-parent"
        >
          <template v-if="epic.parent">Change</template>
          <template v-else><Icon name="lucide:plus" class="h-3 w-3 shrink-0" aria-hidden="true" />Parent</template>
          <template #picker="{ close, phone }">
            <TaskFilterOptions
              :options="parentOptions"
              :value="epic.parentEpicId || 'none'"
              searchable
              :fill="phone"
              testid="epic-parent"
              option-testid="epic-parent-"
              @choose="(id) => (close(), pickParent(id))"
            />
          </template>
        </TaskPropertyChip>
      </div>
    </div>

    <!-- Progress: done / in progress / waiting / blocked, and the target-at-risk hint (lib/task-epic.ts). -->
    <div v-if="tasks.length" class="space-y-1.5" data-testid="epic-progress">
      <div
        class="flex h-1.5 overflow-hidden rounded-full bg-muted"
        role="img"
        :aria-label="`${progress.done} of ${progress.total} done`"
      >
        <i
          v-for="part in progressParts"
          :key="part.key"
          :class="['block', part.color]"
          :style="{ width: part.width }"
        />
      </div>
      <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span data-testid="epic-progress-text">{{ progress.done }} of {{ progress.total }} done</span>
        <span v-if="progress.inProgress">{{ progress.inProgress }} in progress</span>
        <span v-if="progress.waiting">{{ progress.waiting }} waiting</span>
        <span v-if="progress.blocked">{{ progress.blocked }} blocked</span>
        <Badge v-if="risk" variant="warning" class="h-5 px-1.5 text-[11px]" data-testid="epic-risk">{{
          risk.text
        }}</Badge>
      </p>
    </div>

    <!-- AI summary of a long description, then the description (the full view passes its editor here). -->
    <section class="space-y-1" data-testid="epic-description-section">
      <slot name="description">
        <TaskDescriptionSummary v-if="epic.summary && epic.description" :summary="epic.summary" />
        <TaskDescriptionClamp
          v-if="epic.description"
          :lines="epic.summary ? 3 : 6"
          :reset-key="epic.id"
          testid="epic-description-clamp"
        >
          <TaskMentionText :text="epic.description" :members="members" data-testid="epic-description" />
        </TaskDescriptionClamp>
        <p v-else class="text-sm text-muted-foreground" data-testid="epic-no-description">No description.</p>
      </slot>
    </section>

    <!-- Tasks by state. -->
    <section class="space-y-1" data-testid="epic-tasks">
      <h2 class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
        <span class="mr-auto">Tasks · {{ tasks.length }}</span>
        <button type="button" :class="actionClass" data-testid="epic-add-task" @click="$emit('add-task')">
          <Icon name="lucide:plus" class="h-3.5 w-3.5" />Task
        </button>
        <button type="button" :class="actionClass" data-testid="epic-from-library" @click="$emit('from-library')">
          From library
        </button>
        <button type="button" :class="actionClass" data-testid="epic-open-map" @click="$emit('open-map')">Map</button>
      </h2>
      <p v-if="!tasks.length" class="py-2 text-sm text-muted-foreground">No tasks in this epic yet.</p>
      <div v-for="group in groups" :key="group.key" :data-testid="`epic-group-${group.key}`">
        <p class="mt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {{ group.label }} · {{ group.tasks.length }}
          <button
            v-if="group.key === 'done'"
            type="button"
            class="ml-1 normal-case tracking-normal text-primary hover:underline"
            data-testid="epic-done-toggle"
            @click="showDone = !showDone"
          >
            {{ showDone ? 'hide' : 'show' }}
          </button>
        </p>
        <template v-if="group.key !== 'done' || showDone">
          <button
            v-for="task in group.tasks"
            :key="task.id"
            type="button"
            class="flex w-full items-center gap-2 border-t py-1.5 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :data-testid="`epic-task-${task.key}`"
            @click="$emit('open-task', task)"
          >
            <TaskStatusIcon :status="task.status" :size="14" class="shrink-0" />
            <span class="w-16 shrink-0 truncate font-mono text-[11px] text-muted-foreground">{{ task.key }}</span>
            <span class="min-w-0 flex-1 truncate" :class="task.status === 'done' ? 'text-muted-foreground' : ''">{{
              task.title
            }}</span>
            <span
              v-if="needsText(task)"
              class="shrink-0 rounded border border-dashed px-1.5 text-[10.5px] text-muted-foreground"
              >{{ needsText(task) }}</span
            >
            <span v-else-if="metaText(task)" class="shrink-0 text-[11px] text-muted-foreground">{{
              metaText(task)
            }}</span>
          </button>
        </template>
      </div>
    </section>

    <!-- Epics inside, each with done of total. -->
    <section v-if="epic.children.length" ref="children" class="space-y-1" data-testid="epic-children">
      <h2 class="text-sm font-semibold">Epics inside · {{ epic.children.length }}</h2>
      <button
        v-for="child in epic.children"
        :key="child.id"
        type="button"
        class="flex w-full items-center gap-2 border-t py-1.5 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :data-testid="`epic-child-${child.key}`"
        @click="$emit('open-epic', child)"
      >
        <TaskEpicIcon :size="14" />
        <span class="w-16 shrink-0 truncate font-mono text-[11px] text-muted-foreground">{{ child.key }}</span>
        <span class="min-w-0 flex-1 truncate">{{ child.title }}</span>
        <Badge v-if="child.status === 'closed'" variant="muted" class="shrink-0">Closed</Badge>
        <span class="shrink-0 text-[11px] text-muted-foreground">{{ child.done || 0 }} of {{ child.total || 0 }}</span>
      </button>
    </section>

    <slot name="before-comments" />

    <TaskComments
      v-if="api"
      :key="epic.id"
      :api="api"
      :members="members"
      :can-manage="canManage"
      :internal-toggle="false"
      :reload-token="reloadToken"
      :composer-to="composerTo"
    />
  </div>
</template>

<script>
import { areaColorVar } from '~/lib/task-areas'
import { formatCalendarDate } from '~/lib/task-activity'
import { epicProgress, epicTargetRisk, epicTaskGroups } from '~/lib/task-epic'
import { todayInZone } from '~/lib/task-timeline'

const LINK_CLASS =
  'inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-xs text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-6'

/**
 * The epic page's content (Stage 12J), shared by the panel (`TaskEpicPanel`) and the full view (`TaskEpicFullView`):
 * status / lead / target / area chips, the parent line, progress with the "Target at risk" hint, the AI summary and
 * the description (the `description` slot replaces it), its tasks grouped by state, the epics inside and comments.
 * Emits `save` with a PATCH body and asks the host to open tasks and epics, add a task, add from the library or open
 * the epic's map.
 */
export default {
  name: 'TaskEpicBody',
  props: {
    epic: { type: Object, required: true },
    tasks: { type: Array, default: () => [] },
    /** People who can open the project (`/assignees`): lead choices and mentions. */
    members: { type: Array, default: () => [] },
    areas: { type: Array, default: () => [] },
    /** The project's epics (parent choices). */
    epics: { type: Array, default: () => [] },
    /** The epic's API path (comments). */
    api: { type: String, default: '' },
    busy: { type: Object, default: () => ({}) },
    disabled: { type: Boolean, default: false },
    canManage: { type: Boolean, default: false },
    /** A selector to pin the comment composer to (the panel's footer). */
    composerTo: { type: String, default: '' },
    /** Changes when the host hears about a change: comments read again. */
    reloadToken: { type: Number, default: 0 },
  },
  emits: ['save', 'open-task', 'open-epic', 'add-task', 'from-library', 'open-map'],
  data() {
    return { targetDraft: '', showDone: false, today: todayInZone() }
  },
  computed: {
    linkClass() {
      return LINK_CLASS
    },
    actionClass() {
      return 'inline-flex items-center gap-1 text-xs font-normal text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
    },
    statusOptions() {
      return [
        { value: 'open', label: 'Open' },
        { value: 'closed', label: 'Closed' },
      ]
    },
    leadOptions() {
      return [
        { value: 'none', label: 'No lead' },
        ...this.members.map((person) => ({ value: person.userId, label: person.name || person.email })),
      ]
    },
    areaOptions() {
      return [
        { value: 'none', label: this.parentArea ? `From parent (${this.parentArea.name})` : 'No area' },
        ...this.areas.map((area) => ({ value: area.id, label: area.name })),
      ]
    },
    /** The parent's area, which the epic takes while it has none of its own. */
    parentArea() {
      return this.epic.area && this.epic.area.inherited ? this.epic.area : null
    },
    areaText() {
      if (!this.epic.area) return 'No area'
      return this.epic.area.inherited ? `${this.epic.area.name} · from parent` : this.epic.area.name
    },
    /** Top-level epics of the project it can go inside (one level of nesting, Stage 12G). */
    parentOptions() {
      return [
        { value: 'none', label: 'None (top level)' },
        ...this.epics
          .filter(
            (choice) =>
              choice.id !== this.epic.id &&
              !choice.parentEpicId &&
              (choice.status === 'open' || choice.id === this.epic.parentEpicId)
          )
          .map((choice) => ({ value: choice.id, label: choice.title, hint: choice.key })),
      ]
    },
    progress() {
      return epicProgress(this.tasks)
    },
    progressParts() {
      const total = this.progress.total || 1
      return [
        { key: 'done', color: 'bg-success', count: this.progress.done },
        { key: 'inProgress', color: 'bg-warning', count: this.progress.inProgress },
        { key: 'waiting', color: 'bg-info', count: this.progress.waiting },
        { key: 'blocked', color: 'bg-destructive/70', count: this.progress.blocked },
      ]
        .filter((part) => part.count)
        .map((part) => ({ ...part, width: `${(part.count / total) * 100}%` }))
    },
    risk() {
      return epicTargetRisk(this.epic, this.tasks, this.today)
    },
    groups() {
      return epicTaskGroups(this.tasks)
    },
    validTarget() {
      return /^\d{4}-\d{2}-\d{2}$/.test(this.targetDraft) && this.targetDraft >= '1900-01-01'
    },
  },
  methods: {
    change(patch, same = false) {
      if (!same) this.$emit('save', patch)
    },
    pickLead(id) {
      const leadUserId = id === 'none' ? null : id
      this.change({ leadUserId }, leadUserId === (this.epic.leadUserId || null))
    },
    pickArea(id) {
      const areaId = id === 'none' ? null : id
      this.change({ areaId }, areaId === (this.epic.areaId || null))
    },
    pickParent(id) {
      const parentEpicId = id === 'none' ? null : id
      this.change({ parentEpicId }, parentEpicId === (this.epic.parentEpicId || null))
    },
    /** True when the value was a date (or a clear), so the picker can close. */
    pickTarget(value) {
      if (value === '') {
        this.change({ targetDate: null }, !this.epic.targetDate)
        return true
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
      this.change({ targetDate: value }, value === this.epic.targetDate)
      return true
    },
    areaColor(color) {
      return areaColorVar(color)
    },
    /** `2027-01-15` as `15 Jan` this year, else with the year. */
    shortDate(value) {
      const text = formatCalendarDate(value)
      return value.slice(0, 4) === this.today.slice(0, 4) ? text.replace(/ \d{4}$/, '') : text
    },
    initials(name) {
      const parts = String(name || '?')
        .trim()
        .split(/\s+/)
      return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
    },
    /** "Needs VEER-9 +1" on a blocked task. */
    needsText(task) {
      if (task.readiness !== 'blocked') return ''
      const open = (task.needs || []).filter((need) => need.status !== 'done')
      const more = open.length - 1 + (task.needsHidden || 0)
      if (!open.length) return task.needsHidden ? `Needs ${task.needsHidden} hidden` : ''
      return `Needs ${open[0].key}${more > 0 ? ` +${more}` : ''}`
    },
    /** First assignee (+N) · due, or "back <date>" while Waiting. */
    metaText(task) {
      if (task.status === 'waiting' && task.waiting?.until) return `back ${this.shortDate(task.waiting.until)}`
      const people = task.assignees || []
      const who = people.length
        ? `${people[0].name.split(/\s+/)[0]}${people.length > 1 ? ` +${people.length - 1}` : ''}`
        : ''
      const due = task.dueDate && task.status !== 'done' ? this.shortDate(task.dueDate) : ''
      return [who, due].filter(Boolean).join(' · ')
    },
    scrollToChildren() {
      this.$refs.children?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    },
  },
}
</script>
