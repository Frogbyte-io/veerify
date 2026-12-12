<template>
  <div class="space-y-1.5" data-testid="task-detail-fields">
    <!-- Stage 12L: the properties as one wrapping row of chips; each opens its picker. -->
    <div v-if="chipParts.length" class="flex flex-wrap items-center gap-1.5" data-testid="task-detail-chips">
      <TaskPropertyChip
        v-if="shows('status')"
        title="Status"
        hint="Change status"
        :aria-label="`Status: ${statusLabel(task.status)}${readinessText}. Change status`"
        :disabled="disabled || busy.status"
        testid="task-detail-status"
      >
        <TaskStatusIcon :status="task.status" :size="14" class="shrink-0" />
        <span class="truncate">{{ statusLabel(task.status) }}</span>
        <span
          v-if="task.readiness === 'blocked'"
          class="rounded-full border border-dashed px-1.5 text-[11px] leading-4 text-muted-foreground"
          data-testid="task-readiness-blocked"
          >Blocked</span
        >
        <span
          v-else-if="task.readiness === 'ready'"
          class="rounded-full bg-primary/12 px-1.5 text-[11px] leading-4 text-primary dark:text-info"
          data-testid="task-readiness-ready"
          >Ready</span
        >
        <template #picker="{ close, phone }">
          <TaskFilterOptions
            :options="statusOptions"
            :value="task.status"
            :fill="phone"
            testid="task-detail-status"
            option-testid="task-detail-status-"
            @choose="
              (status) => {
                close()
                pickStatus(status)
              }
            "
          >
            <template #lead="{ option }">
              <TaskStatusIcon :status="option.value" :size="14" class="shrink-0" />
            </template>
          </TaskFilterOptions>
        </template>
      </TaskPropertyChip>

      <TaskPropertyChip
        v-if="!personal && shows('assignees')"
        title="Assignees"
        hint="Change assignees"
        :aria-label="`Assignees: ${assigneesText}. Change assignees`"
        :empty="!assignees.length"
        :disabled="disabled || busy.assignees"
        width="w-64"
        testid="task-detail-assignees"
      >
        <template v-if="assignees.length">
          <span class="flex shrink-0 items-center">
            <Avatar
              v-for="person in assignees.slice(0, 3)"
              :key="person.id"
              class="-ml-1 h-5 w-5 border border-background first:ml-0"
              :data-testid="`task-assignee-avatar-${person.id}`"
            >
              <AvatarImage v-if="person.image" :src="person.image" :alt="person.name" />
              <AvatarFallback class="text-[9px]">{{ initials(person.name) }}</AvatarFallback>
            </Avatar>
          </span>
          <span class="truncate">{{ assignees.length > 1 ? firstName(assignees[0].name) : assignees[0].name }}</span>
          <span v-if="assignees.length > 1" class="shrink-0 text-muted-foreground">+{{ assignees.length - 1 }}</span>
        </template>
        <template v-else>
          <Icon name="lucide:plus" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Assignee
        </template>
        <template #picker="{ phone }">
          <TaskFilterOptions
            :options="memberOptions"
            :value="assignedValue"
            multiple
            searchable
            :fill="phone"
            testid="task-detail-assignees"
            option-testid="task-detail-assignee-"
            @choose="toggleAssignee"
          />
          <p v-if="!members.length" class="px-3 pb-3 text-sm text-muted-foreground">No members to assign</p>
        </template>
      </TaskPropertyChip>

      <TaskPropertyChip
        v-if="shows('due')"
        title="Due date"
        :hint="task.dueDate ? 'Change due date' : 'Set a due date'"
        :aria-label="task.dueDate ? `Due ${task.dueDate}. Change due date` : 'No due date. Set a due date'"
        :empty="!task.dueDate"
        :disabled="disabled || busy.due"
        width="w-64"
        testid="task-detail-due"
      >
        <template v-if="task.dueDate">
          <Icon
            :name="dueTone === 'overdue' ? 'lucide:clock-alert' : 'lucide:calendar'"
            :class="['h-3.5 w-3.5 shrink-0', dueToneClass]"
            aria-hidden="true"
          />
          <span :class="['truncate', dueToneClass]" :data-tone="dueTone || 'none'">{{ dueLabel }}</span>
        </template>
        <template v-else>
          <Icon name="lucide:plus" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Due date
        </template>
        <template #picker="{ close }">
          <div class="space-y-3 p-3">
            <input
              type="date"
              :value="task.dueDate || ''"
              :min="task.startDate || undefined"
              aria-label="Due date"
              class="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
              data-testid="task-detail-due-input"
              @change="pickDue($event.target.value) && close()"
            />
            <div class="flex flex-wrap gap-1.5">
              <Button
                v-for="choice in dueChoices"
                :key="choice.key"
                variant="outline"
                size="sm"
                :data-testid="`task-detail-due-${choice.key}`"
                @click="pickDue(choice.date) && close()"
              >
                {{ choice.label }}
              </Button>
            </div>
            <Button
              v-if="task.dueDate"
              variant="ghost"
              size="sm"
              class="w-full justify-start text-muted-foreground"
              data-testid="task-detail-due-clear"
              @click="pickDue('') && close()"
            >
              <Icon name="lucide:x" class="mr-1.5 h-3.5 w-3.5" />Clear the due date
            </Button>
          </div>
        </template>
      </TaskPropertyChip>

      <TaskPropertyChip
        v-if="shows('priority')"
        title="Priority"
        hint="Change priority"
        :aria-label="`Priority: ${priorityLabel(task.priority)}. Change priority`"
        :empty="task.priority === 'none'"
        :disabled="disabled || busy.priority"
        testid="task-detail-priority"
      >
        <template v-if="task.priority !== 'none'">
          <TaskMeta :priority="task.priority" only="priority" />
          <span class="truncate">{{ priorityLabel(task.priority) }}</span>
        </template>
        <template v-else>
          <Icon name="lucide:plus" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Priority
        </template>
        <template #picker="{ close, phone }">
          <TaskFilterOptions
            :options="priorityOptions"
            :value="task.priority"
            :fill="phone"
            testid="task-detail-priority"
            option-testid="task-detail-priority-"
            @choose="
              (priority) => {
                close()
                change({ priority }, priority === task.priority)
              }
            "
          >
            <template #lead="{ option }">
              <TaskMeta :priority="option.value" only="priority" class="w-3.5 shrink-0" />
            </template>
          </TaskFilterOptions>
        </template>
      </TaskPropertyChip>
    </div>

    <!-- Epic · area · labels: one muted line of what is set, each part opens its picker; "+" adds what is missing. -->
    <div
      v-if="contextShown"
      class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground"
      data-testid="task-detail-context"
    >
      <template v-for="(part, index) in contextParts" :key="part">
        <span v-if="index" aria-hidden="true">·</span>
        <TaskPropertyChip
          v-if="part === 'epic'"
          variant="link"
          title="Epic"
          hint="Change epic"
          :aria-label="`Epic: ${task.epic.title}. Change epic`"
          :disabled="disabled || busy.epic"
          width="w-72"
          testid="task-detail-epic"
        >
          <Icon name="lucide:layers" class="h-3 w-3 shrink-0" aria-hidden="true" />
          <span class="truncate">{{ task.epic.title }}</span>
          <template #picker="{ close, phone }">
            <TaskFilterOptions
              :options="epicOptions"
              :value="task.epicId || 'none'"
              searchable
              :fill="phone"
              testid="task-detail-epic"
              option-testid="task-detail-epic-"
              @choose="
                (id) => {
                  close()
                  pickEpic(id)
                }
              "
            />
          </template>
        </TaskPropertyChip>
        <!-- Stage 12G adds the task's area here (#287): the host passes it in the `area` slot. -->
        <slot v-else-if="part === 'area'" name="area" />
        <TaskLabelPicker
          v-else-if="part === 'labels'"
          :labels="labels"
          :selected="labelIds"
          :api="api"
          :disabled="disabled || busy.labels"
          testid="task-detail-labels"
          @change="(_ids, delta) => saveLabels(delta)"
          @created="$emit('label-created', $event)"
        >
          <template #trigger>
            <button
              type="button"
              :class="linkClass"
              :disabled="disabled || busy.labels"
              title="Change labels"
              :aria-label="`Labels: ${task.labels.map((label) => label.name).join(', ')}. Change labels`"
              data-testid="task-detail-labels"
            >
              <span
                v-for="label in task.labels"
                :key="label.id"
                class="inline-flex min-w-0 items-center gap-1"
                :data-testid="`task-detail-label-${label.name}`"
              >
                <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: label.color }" />
                <span class="max-w-32 truncate">{{ label.name }}</span>
              </span>
            </button>
          </template>
        </TaskLabelPicker>
      </template>

      <!-- What is missing, added from the end of the line. -->
      <TaskPropertyChip
        v-if="epicAddable"
        variant="link"
        title="Epic"
        hint="Add to an epic"
        aria-label="No epic. Add to an epic"
        empty
        :disabled="disabled || busy.epic"
        width="w-72"
        testid="task-detail-epic"
      >
        <Icon name="lucide:plus" class="h-3 w-3 shrink-0" aria-hidden="true" />Epic
        <template #picker="{ close, phone }">
          <TaskFilterOptions
            :options="epicOptions"
            value="none"
            searchable
            :fill="phone"
            testid="task-detail-epic"
            option-testid="task-detail-epic-"
            @choose="
              (id) => {
                close()
                pickEpic(id)
              }
            "
          />
        </template>
      </TaskPropertyChip>
      <TaskLabelPicker
        v-if="labelsAddable"
        :labels="labels"
        :selected="[]"
        :api="api"
        :disabled="disabled || busy.labels"
        testid="task-detail-labels"
        @change="(_ids, delta) => saveLabels(delta)"
        @created="$emit('label-created', $event)"
      >
        <template #trigger>
          <button
            type="button"
            :class="[linkClass, 'border border-dashed px-1.5']"
            :disabled="disabled || busy.labels"
            title="Add labels"
            aria-label="No labels. Add labels"
            data-testid="task-detail-labels"
          >
            <Icon name="lucide:plus" class="h-3 w-3 shrink-0" aria-hidden="true" />Label
          </button>
        </template>
      </TaskLabelPicker>
    </div>

    <TaskWaitingDialog v-model:open="waitingOpen" @confirm="change({ status: 'waiting', ...$event })" />
  </div>
</template>

<script>
import { dueTone, formatDueDate } from '~/lib/task-due'
import { addDays, mondayOf, todayInZone } from '~/lib/task-timeline'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_STATUSES, TASK_STATUS_LABELS } from '~/lib/tasks'

/** The chips under the title, in the order shown. */
const CHIP_PARTS = ['status', 'assignees', 'due', 'priority']

/**
 * The task panel's properties (Stage 12L): Status, Assignees, Due and Priority as chips under the title, then one muted
 * line with Epic · area · labels. Every part opens its picker (a bottom sheet on phones); empty ones show as dashed
 * `+ Due date` chips. Emits `save` with a PATCH body: assignees and labels as deltas (`addAssigneeIds` /
 * `removeAssigneeIds`, `addLabelIds` / `removeLabelIds`), so a change made elsewhere meanwhile is never undone. A
 * personal task has no people, labels or epic. The panel queues and applies the saves. Start date, the full label
 * editor and GitHub details are on the full view only.
 */
export default {
  name: 'TaskDetailFields',
  props: {
    task: { type: Object, required: true },
    personal: { type: Boolean, default: false },
    /** People who can be assigned (`/assignees`: `{ userId, name, email }`). */
    members: { type: Array, default: () => [] },
    labels: { type: Array, default: () => [] },
    epics: { type: Array, default: () => [] },
    /** The project's Tasks API base (label creation). */
    api: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    /** Fields with a save in flight (`{ status: true }`): disabled until it settles. */
    busy: { type: Object, default: () => ({}) },
    /** Parts switched off in the task pane (Choose fields…, `lib/task-pane.ts`). */
    off: { type: Array, default: () => [] },
    /** The compact pane: only these parts. */
    only: { type: Array, default: null },
  },
  emits: ['save', 'label-created'],
  data() {
    return { waitingOpen: false }
  },
  computed: {
    assignees() {
      return this.task.assignees || []
    },
    assigneesText() {
      return this.assignees.length ? this.assignees.map((person) => person.name).join(', ') : 'Nobody'
    },
    assignedValue() {
      return this.assignees.map((person) => person.id).join(',')
    },
    readinessText() {
      if (this.task.readiness === 'blocked') return ', blocked'
      return this.task.readiness === 'ready' ? ', ready' : ''
    },
    chipParts() {
      return CHIP_PARTS.filter((part) => this.shows(part) && !(this.personal && part === 'assignees'))
    },
    statusOptions() {
      return TASK_STATUSES.map((status) => ({ value: status, label: this.statusLabel(status) }))
    },
    priorityOptions() {
      return TASK_PRIORITIES.map((priority) => ({
        value: priority,
        label: priority === 'none' ? 'No priority' : this.priorityLabel(priority),
      }))
    },
    memberOptions() {
      return this.members.map((person) => ({ value: person.userId, label: person.name || person.email }))
    },
    epicOptions() {
      return [
        { value: 'none', label: 'No epic' },
        ...this.epics.map((epic) => ({ value: epic.id, label: epic.title, hint: epic.key })),
      ]
    },
    labelIds() {
      return (this.task.labels || []).map((label) => label.id)
    },
    /** The context line's set parts, in order (the area comes from the host's slot, Stage 12G). */
    contextParts() {
      if (this.personal) return []
      const parts = []
      if (this.shows('epic') && this.task.epic) parts.push('epic')
      if (this.$slots.area) parts.push('area')
      if (this.shows('labels') && this.task.labels?.length) parts.push('labels')
      return parts
    },
    epicAddable() {
      return !this.personal && this.shows('epic') && !this.task.epic
    },
    labelsAddable() {
      return !this.personal && this.shows('labels') && !this.task.labels?.length
    },
    contextShown() {
      return this.contextParts.length > 0 || this.epicAddable || this.labelsAddable
    },
    linkClass() {
      return 'inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60 sm:h-6'
    },
    today() {
      return todayInZone()
    },
    dueTone() {
      return dueTone({ dueDate: this.task.dueDate, status: this.task.status }, this.today)
    },
    dueToneClass() {
      if (this.dueTone === 'overdue') return 'font-medium text-red-600 dark:text-red-400'
      if (this.dueTone === 'today') return 'font-medium text-amber-600 dark:text-amber-400'
      return ''
    },
    dueLabel() {
      return formatDueDate(this.task.dueDate, this.today)
    },
    dueChoices() {
      const today = this.today
      return [
        { key: 'today', label: 'Today', date: today },
        { key: 'tomorrow', label: 'Tomorrow', date: addDays(today, 1) },
        { key: 'next-week', label: 'Next Monday', date: addDays(mondayOf(today), 7) },
      ]
    },
  },
  methods: {
    shows(part) {
      if (this.only && !this.only.includes(part)) return false
      return !this.off.includes(part)
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    priorityLabel(priority) {
      return TASK_PRIORITY_LABELS[priority] || 'None'
    },
    initials(name) {
      return (name || '?')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((word) => word[0].toUpperCase())
        .join('')
    },
    firstName(name) {
      return (name || '').split(/\s+/)[0] || name
    },
    /** Waiting asks why and until when first (Stage 12A). */
    pickStatus(status) {
      if (status === 'waiting' && this.task.status !== 'waiting') this.waitingOpen = true
      else this.change({ status }, status === this.task.status)
    },
    pickEpic(id) {
      const epicId = id === 'none' ? null : id
      this.change({ epicId }, epicId === (this.task.epicId || null))
    },
    change(patch, same = false) {
      if (!same) this.$emit('save', patch)
    },
    /** True when the value was a date (or a clear), so the picker can close. */
    pickDue(value) {
      if (value === '') {
        this.change({ dueDate: null }, !this.task.dueDate)
        return true
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
      this.change({ dueDate: value }, value === this.task.dueDate)
      return true
    },
    isAssigned(userId) {
      return this.assignees.some((person) => person.id === userId)
    },
    toggleAssignee(userId) {
      this.$emit('save', this.isAssigned(userId) ? { removeAssigneeIds: [userId] } : { addAssigneeIds: [userId] })
    },
    saveLabels(delta) {
      const body = {}
      if (delta.add?.length) body.addLabelIds = delta.add
      if (delta.remove?.length) body.removeLabelIds = delta.remove
      if (Object.keys(body).length) this.$emit('save', body)
    },
  },
}
</script>
