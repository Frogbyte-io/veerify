<template>
  <dl class="grid grid-cols-[6.5rem_1fr] items-center gap-x-3 gap-y-1.5 text-sm" data-testid="task-detail-fields">
    <dt class="text-muted-foreground">Status</dt>
    <dd>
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
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            v-for="status in statuses"
            :key="status"
            :data-testid="`task-detail-status-${status}`"
            @select="change({ status }, status === task.status)"
          >
            <TaskStatusIcon :status="status" :size="14" class="mr-2" />
            {{ statusLabel(status) }}
            <Icon v-if="status === task.status" name="lucide:check" class="ml-auto h-4 w-4" />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </dd>

    <template v-if="!personal">
      <dt class="text-muted-foreground">Assignees</dt>
      <dd>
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

    <dt class="text-muted-foreground">Priority</dt>
    <dd>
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

    <dt class="text-muted-foreground">Due</dt>
    <dd class="flex items-center gap-1">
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

    <template v-if="!personal">
      <dt class="text-muted-foreground">Labels</dt>
      <dd class="flex flex-wrap items-center gap-1">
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

      <dt class="text-muted-foreground">Epic</dt>
      <dd>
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

    <template v-if="task.github">
      <dt class="text-muted-foreground">GitHub</dt>
      <dd><TaskGithubBadges :github="task.github" /></dd>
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
    /** The project's Tasks API base (label creation). */
    api: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    /** Fields with a save in flight (`{ status: true }`): disabled until it settles. */
    busy: { type: Object, default: () => ({}) },
  },
  emits: ['save', 'label-created'],
  data() {
    return { statuses: TASK_STATUSES, priorities: TASK_PRIORITIES }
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
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    priorityLabel(priority) {
      return TASK_PRIORITY_LABELS[priority] || 'None'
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
