<template>
  <Dialog :open="open" @update:open="!saving && $emit('update:open', $event)">
    <DialogContent class="sm:max-w-[640px]" data-testid="task-conflict-dialog">
      <DialogHeader>
        <DialogTitle>Resolve the GitHub conflict</DialogTitle>
        <DialogDescription>
          These changed differently here and on {{ github.repoFullName }}#{{ github.number }}. Choose what both sides
          keep; the issue is updated to match.
        </DialogDescription>
      </DialogHeader>
      <div class="max-h-[60vh] space-y-5 overflow-y-auto pr-1">
        <fieldset
          v-for="item in fields"
          :key="item.field"
          class="space-y-2"
          :data-testid="`task-conflict-field-${item.field}`"
        >
          <legend class="text-sm font-medium">{{ labelOf(item.field) }}</legend>
          <label
            v-for="side in sides(item)"
            :key="side.choice"
            :class="[
              'flex cursor-pointer gap-2 rounded-md border p-2.5 text-sm',
              choices[item.field] === side.choice ? 'border-primary bg-primary/5' : '',
            ]"
          >
            <input
              v-model="choices[item.field]"
              type="radio"
              class="mt-0.5"
              :name="`conflict-${item.field}`"
              :value="side.choice"
              :data-testid="`task-conflict-${item.field}-${side.choice}`"
            />
            <span class="min-w-0 space-y-0.5">
              <span class="block text-xs text-muted-foreground">{{ side.label }}</span>
              <span v-if="side.choice !== 'edit'" class="block whitespace-pre-wrap break-words">{{ side.text }}</span>
            </span>
          </label>
          <template v-if="choices[item.field] === 'edit'">
            <Input
              v-if="item.field === 'title'"
              v-model="edits.title"
              maxlength="300"
              aria-label="New title"
              data-testid="task-conflict-title-value"
            />
            <Textarea
              v-else
              v-model="edits.description"
              class="min-h-[120px]"
              aria-label="New description"
              data-testid="task-conflict-description-value"
            />
          </template>
        </fieldset>
      </div>
      <DialogFooter>
        <Button variant="outline" :disabled="saving" @click="$emit('update:open', false)">Cancel</Button>
        <Button :disabled="saving || !complete" data-testid="task-conflict-save" @click="save">
          <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Keep these
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { TASK_PRIORITY_LABELS, TASK_TYPE_LABELS } from '~/lib/tasks'

const LABELS = {
  title: 'Title',
  description: 'Description',
  open: 'Open or closed',
  type: 'Type',
  priority: 'Priority',
}

/**
 * Resolving a GitHub sync conflict (Stage 07B): per field, Veerify's value, GitHub's, or (title and description) a new
 * one. Values come from `TaskDto.github.conflicts` in GitHub form, so mentions show as `@login`.
 */
export default {
  name: 'TaskConflictDialog',
  props: {
    open: { type: Boolean, default: false },
    /** `TaskDto.github`. */
    github: { type: Object, required: true },
    /** The task's API base (`/api/tasks/projects/<id>/<taskId>`). */
    api: { type: String, required: true },
  },
  emits: ['update:open', 'resolved'],
  data() {
    return { choices: {}, edits: { title: '', description: '' }, saving: false }
  },
  computed: {
    fields() {
      return (this.github.conflicts || []).filter((item) => item.field !== 'assignees')
    },
    complete() {
      return this.fields.every((item) => {
        const choice = this.choices[item.field]
        if (!choice) return false
        return choice !== 'edit' || item.field !== 'title' || this.edits.title.trim().length > 0
      })
    },
  },
  watch: {
    open(value) {
      if (!value) return
      this.choices = {}
      const title = this.fields.find((item) => item.field === 'title')
      const description = this.fields.find((item) => item.field === 'description')
      this.edits = { title: String(title?.veerify ?? ''), description: String(description?.veerify ?? '') }
    },
  },
  methods: {
    labelOf(field) {
      return LABELS[field] || field
    },
    display(field, value) {
      if (field === 'open') return value ? 'Open' : 'Closed (Done)'
      if (field === 'type') return TASK_TYPE_LABELS[value] || String(value ?? '')
      if (field === 'priority') return TASK_PRIORITY_LABELS[value] || String(value ?? '')
      const text = String(value ?? '')
      return text || '(empty)'
    },
    sides(item) {
      const list = [
        { choice: 'veerify', label: 'Veerify', text: this.display(item.field, item.veerify) },
        { choice: 'github', label: 'GitHub', text: this.display(item.field, item.github) },
      ]
      if (item.field === 'title' || item.field === 'description') {
        list.push({ choice: 'edit', label: 'Write a new one', text: '' })
      }
      return list
    },
    async save() {
      const fields = {}
      for (const item of this.fields) {
        const choice = this.choices[item.field]
        fields[item.field] = choice === 'edit' ? { choice, value: this.edits[item.field] } : { choice }
      }
      this.saving = true
      try {
        const response = await $fetch(`${this.api}/github/conflict`, { method: 'POST', body: { fields } })
        toast.success('Conflict resolved')
        this.$emit('resolved', response?.data ?? null)
        this.$emit('update:open', false)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not resolve the conflict'))
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
