<template>
  <dl
    :class="[
      'grid items-center gap-x-3 gap-y-1.5 text-sm',
      customize ? 'grid-cols-[9rem_1fr]' : 'grid-cols-[6.5rem_1fr]',
    ]"
    data-testid="task-detail-fields"
  >
    <template v-if="shows('status')">
      <dt :class="dtClass('status')">
        <TaskPanePartSwitch
          v-if="customize"
          part="status"
          label="Status"
          :on="!isOff('status')"
          @toggle="$emit('toggle-part', $event)"
        />Status
      </dt>
      <dd :class="ddClass('status')">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              :class="chipClass"
              :disabled="disabled || busy.status"
              :aria-label="`Status: ${statusLabel(task.status)}`"
              data-testid="task-detail-status"
            >
              <TaskStatusIcon :status="task.status" :size="14" />
              {{ statusLabel(task.status) }}
            </button>
          </DropdownMenuTrigger>
          <TaskReadinessChip :task="task" class="ml-1" />
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              v-for="status in statuses"
              :key="status"
              :data-testid="`task-detail-status-${status}`"
              @select="pickStatus(status)"
            >
              <TaskStatusIcon :status="status" :size="14" class="mr-2" />
              {{ statusLabel(status) }}
              <Icon v-if="status === task.status" name="lucide:check" class="ml-auto h-4 w-4" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TaskWaitingDialog v-model:open="waitingOpen" @confirm="change({ status: 'waiting', ...$event })" />
      </dd>
    </template>

    <template v-if="!personal && shows('assignees')">
      <dt :class="dtClass('assignees')">
        <TaskPanePartSwitch
          v-if="customize"
          part="assignees"
          label="Assignees"
          :on="!isOff('assignees')"
          @toggle="$emit('toggle-part', $event)"
        />Assignees
      </dt>
      <dd :class="ddClass('assignees')">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              :class="chipClass"
              :disabled="disabled || busy.assignees"
              :aria-label="`Assignees: ${assigneesText}`"
              data-testid="task-detail-assignees"
            >
              <template v-if="task.assignees?.length">
                <TaskAssignees :assignees="task.assignees" />
                <span class="truncate">{{ task.assignees.map((person) => person.name).join(', ') }}</span>
              </template>
              <span v-else class="text-muted-foreground">Nobody</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="max-h-72 overflow-y-auto">
            <p v-if="!members.length" class="px-2 py-1.5 text-sm text-muted-foreground">No members to assign</p>
            <DropdownMenuCheckboxItem
              v-for="person in members"
              :key="person.userId"
              :model-value="isAssigned(person.userId)"
              :data-testid="`task-detail-assignee-${person.userId}`"
              @select.prevent="toggleAssignee(person.userId)"
            >
              {{ person.name || person.email }}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </dd>
    </template>

    <template v-if="shows('priority')">
      <dt :class="dtClass('priority')">
        <TaskPanePartSwitch
          v-if="customize"
          part="priority"
          label="Priority"
          :on="!isOff('priority')"
          @toggle="$emit('toggle-part', $event)"
        />Priority
      </dt>
      <dd :class="ddClass('priority')">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              :class="chipClass"
              :disabled="disabled || busy.priority"
              :aria-label="`Priority: ${priorityLabel(task.priority)}`"
              data-testid="task-detail-priority"
            >
              {{ priorityLabel(task.priority) }}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              v-for="priority in priorities"
              :key="priority"
              :data-testid="`task-detail-priority-${priority}`"
              @select="change({ priority }, priority === task.priority)"
            >
              {{ priorityLabel(priority) }}
              <Icon v-if="priority === task.priority" name="lucide:check" class="ml-auto h-4 w-4" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </dd>
    </template>

    <template v-if="shows('due')">
      <dt :class="dtClass('due')">
        <TaskPanePartSwitch
          v-if="customize"
          part="due"
          label="Due"
          :on="!isOff('due')"
          @toggle="$emit('toggle-part', $event)"
        />Due
      </dt>
      <dd :class="[ddClass('due'), 'flex items-center gap-1']">
        <input
          type="date"
          :value="task.dueDate || ''"
          :min="task.startDate || undefined"
          :disabled="disabled || busy.due"
          aria-label="Due date"
          class="h-7 rounded-md border border-transparent bg-transparent px-1.5 text-sm hover:border-input focus-visible:border-input focus-visible:outline-none"
          data-testid="task-detail-due"
          @change="pickDue($event.target.value)"
        />
        <Button
          v-if="task.dueDate"
          variant="ghost"
          size="icon"
          class="h-6 w-6"
          aria-label="Clear the due date"
          :disabled="disabled || busy.due"
          data-testid="task-detail-due-clear"
          @click="change({ dueDate: null })"
        >
          <Icon name="lucide:x" class="h-3.5 w-3.5" />
        </Button>
      </dd>
    </template>

    <template v-if="!personal && shows('labels')">
      <dt :class="dtClass('labels')">
        <TaskPanePartSwitch
          v-if="customize"
          part="labels"
          label="Labels"
          :on="!isOff('labels')"
          @toggle="$emit('toggle-part', $event)"
        />Labels
      </dt>
      <dd :class="[ddClass('labels'), 'flex flex-wrap items-center gap-1']">
        <TaskLabelChip
          v-for="label in task.labels"
          :key="label.id"
          :label="label"
          removable
          :disabled="disabled || busy.labels"
          @remove="$emit('save', { removeLabelIds: [label.id] })"
        />
        <TaskLabelPicker
          :labels="labels"
          :selected="(task.labels || []).map((label) => label.id)"
          :api="api"
          :disabled="disabled || busy.labels"
          testid="task-detail-labels"
          @change="(_ids, delta) => saveLabels(delta)"
          @created="$emit('label-created', $event)"
        />
      </dd>
    </template>

    <template v-if="!personal && shows('epic')">
      <dt :class="dtClass('epic')">
        <TaskPanePartSwitch
          v-if="customize"
          part="epic"
          label="Epic"
          :on="!isOff('epic')"
          @toggle="$emit('toggle-part', $event)"
        />Epic
      </dt>
      <dd :class="ddClass('epic')">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              :class="chipClass"
              :disabled="disabled || busy.epic"
              :aria-label="`Epic: ${task.epic ? task.epic.title : 'No epic'}`"
              data-testid="task-detail-epic"
            >
              <span v-if="task.epic" class="truncate">{{ task.epic.title }}</span>
              <span v-else class="text-muted-foreground">No epic</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="max-h-72 overflow-y-auto">
            <DropdownMenuItem data-testid="task-detail-epic-none" @select="change({ epicId: null }, !task.epicId)">
              No epic
              <Icon v-if="!task.epicId" name="lucide:check" class="ml-auto h-4 w-4" />
            </DropdownMenuItem>
            <DropdownMenuItem
              v-for="epic in epics"
              :key="epic.id"
              :data-testid="`task-detail-epic-${epic.id}`"
              @select="change({ epicId: epic.id }, epic.id === task.epicId)"
            >
              <span class="mr-2 font-mono text-xs text-muted-foreground">{{ epic.key }}</span>
              <span class="truncate">{{ epic.title }}</span>
              <Icon v-if="epic.id === task.epicId" name="lucide:check" class="ml-auto h-4 w-4" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </dd>
    </template>

    <template v-if="!personal && shows('area')">
      <dt :class="dtClass('area')">
        <TaskPanePartSwitch
          v-if="customize"
          part="area"
          label="Area"
          :on="!isOff('area')"
          @toggle="$emit('toggle-part', $event)"
        />Area
      </dt>
      <dd :class="ddClass('area')">
        <TaskAreaMenu
          :task="task"
          :areas="areas"
          :disabled="disabled || busy.area"
          :chip-class="chipClass"
          @save="change($event)"
        />
      </dd>
    </template>

    <!-- Stage 12A: Needs / Unlocks rows (the panel passes TaskDependencies in its grid layout). -->
    <slot name="dependencies" />

    <template v-if="task.github && shows('github')">
      <dt :class="dtClass('github')">
        <TaskPanePartSwitch
          v-if="customize"
          part="github"
          label="GitHub"
          :on="!isOff('github')"
          @toggle="$emit('toggle-part', $event)"
        />GitHub
      </dt>
      <dd :class="ddClass('github')"><TaskGithubBadges :github="task.github" /></dd>
    </template>
  </dl>
</template>

<script>
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_STATUSES, TASK_STATUS_LABELS } from '~/lib/tasks'

/**
 * The detail panel's fields as editable chips (status, assignees, priority, due date, labels, epic). Emits `save` with
 * a PATCH body: assignees and labels as deltas (`addAssigneeIds` / `removeAssigneeIds`, `addLabelIds` /
 * `removeLabelIds`), so a change made elsewhere meanwhile is never undone. A personal task has no people, labels or
 * epic. The panel queues and applies the saves.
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
    /** The project's areas (Stage 12G), in lane order. */
    areas: { type: Array, default: () => [] },
    /** The project's Tasks API base (label creation). */
    api: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    /** Fields with a save in flight (`{ status: true }`): disabled until it settles. */
    busy: { type: Object, default: () => ({}) },
    /** Parts switched off in the task pane (#230): hidden, or shown dimmed with their switch while `customize`. */
    off: { type: Array, default: () => [] },
    /** The pane's Choose fields… mode: every field shows, each with a switch. */
    customize: { type: Boolean, default: false },
    /** The compact pane: only these fields (switches and `off` aside). */
    only: { type: Array, default: null },
  },
  emits: ['save', 'label-created', 'toggle-part'],
  data() {
    return { statuses: TASK_STATUSES, priorities: TASK_PRIORITIES, waitingOpen: false }
  },
  computed: {
    assigneesText() {
      return this.task.assignees?.length ? this.task.assignees.map((person) => person.name).join(', ') : 'Nobody'
    },
    chipClass() {
      return 'inline-flex h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60'
    },
  },
  methods: {
    isOff(part) {
      return this.off.includes(part)
    },
    shows(part) {
      if (this.only) return this.only.includes(part) && !this.isOff(part)
      return this.customize || !this.isOff(part)
    },
    dtClass(part) {
      return ['flex items-center gap-2 text-muted-foreground', this.customize && this.isOff(part) ? 'opacity-50' : '']
    },
    ddClass(part) {
      // min-w-0: a long value (assignee names) truncates instead of widening the grid past the pane.
      return this.customize && this.isOff(part) ? 'min-w-0 opacity-50' : 'min-w-0'
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    priorityLabel(priority) {
      return TASK_PRIORITY_LABELS[priority] || 'None'
    },
    /** Waiting asks why and until when first (Stage 12A). */
    pickStatus(status) {
      if (status === 'waiting' && this.task.status !== 'waiting') this.waitingOpen = true
      else this.change({ status }, status === this.task.status)
    },
    change(patch, same = false) {
      if (!same) this.$emit('save', patch)
    },
    pickDue(value) {
      if (value === '') this.change({ dueDate: null }, !this.task.dueDate)
      else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) this.change({ dueDate: value }, value === this.task.dueDate)
    },
    isAssigned(userId) {
      return (this.task.assignees || []).some((person) => person.id === userId)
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
