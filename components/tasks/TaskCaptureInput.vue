<template>
  <div class="relative min-w-0 flex-1">
    <Input
      ref="input"
      :model-value="modelValue"
      class="h-9 min-w-0"
      :placeholder="placeholder"
      autocomplete="off"
      aria-label="Quick add"
      role="combobox"
      :aria-expanded="Boolean(suggestion)"
      aria-autocomplete="list"
      :disabled="disabled"
      :data-testid="testid"
      @update:model-value="onInput"
      @keydown="onKeydown"
      @keyup="onKeyup"
      @click="update"
      @blur="onBlur"
    />
    <div
      v-if="suggestion"
      class="absolute left-0 top-full z-20 mt-1 w-72 overflow-hidden rounded-md border bg-popover shadow-md"
      role="listbox"
      data-testid="task-capture-suggestions"
    >
      <p v-if="suggestion.kind === 'name'" class="border-b px-3 py-1.5 text-xs text-muted-foreground">Tab to tag</p>
      <button
        v-for="(option, index) in options"
        :key="option.id"
        type="button"
        role="option"
        :aria-selected="index === active"
        :class="[
          'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm',
          index === active ? 'bg-muted' : 'hover:bg-muted/60',
        ]"
        :data-testid="`task-capture-option-${option.id}`"
        @mousedown.prevent="choose(option)"
      >
        <Icon :name="option.icon" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="truncate">{{ option.label }}</span>
        <span class="ml-auto shrink-0 text-xs text-muted-foreground">{{ option.tag }}</span>
      </button>
    </div>
  </div>
</template>

<script>
import { applyCaptureSuggestion, captureSuggestionAt, personTag, projectTag } from '~/lib/task-capture'

/**
 * The quick-add field: `@` opens a picker of people, `#` of projects, and four letters of a first name offer that
 * person. Arrows move; Tab picks; Enter picks after `@` / `#` (on a plain name Enter adds the task as typed); Escape
 * closes until the word changes.
 */
export default {
  name: 'TaskCaptureInput',
  props: {
    modelValue: { type: String, default: '' },
    people: { type: Array, default: () => [] },
    projects: { type: Array, default: () => [] },
    placeholder: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    testid: { type: String, default: undefined },
  },
  emits: ['update:modelValue'],
  data() {
    return { suggestion: null, active: 0, dismissed: null }
  },
  computed: {
    options() {
      const found = this.suggestion
      if (!found) return []
      if (found.kind === 'project') {
        return found.projects.map((project) => ({
          id: project.id,
          label: project.name,
          tag: projectTag(project),
          icon: 'lucide:folder',
        }))
      }
      return found.people.map((person) => ({
        id: person.userId,
        label: person.name,
        tag: personTag(person, this.people),
        icon: 'lucide:user',
      }))
    },
  },
  methods: {
    element() {
      return this.$refs.input?.$el
    },
    focus() {
      this.element()?.focus()
    },
    onInput(value) {
      this.$emit('update:modelValue', String(value))
      this.$nextTick(this.update)
    },
    update() {
      const el = this.element()
      if (!el || document.activeElement !== el) {
        this.suggestion = null
        return
      }
      const found = captureSuggestionAt(el.value, el.selectionStart ?? el.value.length, {
        people: this.people,
        projects: this.projects,
      })
      // Escape on a word keeps its picker closed until another word is typed.
      if (found && this.dismissed && found.start === this.dismissed.start && found.kind === this.dismissed.kind) {
        this.suggestion = null
        return
      }
      this.dismissed = null
      if (found?.start !== this.suggestion?.start || found?.query !== this.suggestion?.query) this.active = 0
      this.suggestion = found
    },
    onKeydown(event) {
      if (event.isComposing || !this.suggestion || !this.options.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        this.active = (this.active + step + this.options.length) % this.options.length
      } else if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        this.choose(this.options[this.active])
      } else if (event.key === 'Enter' && this.suggestion.kind !== 'name') {
        event.preventDefault()
        this.choose(this.options[this.active])
      } else if (event.key === 'Escape') {
        event.preventDefault()
        this.dismissed = { start: this.suggestion.start, kind: this.suggestion.kind }
        this.suggestion = null
      }
    },
    onKeyup(event) {
      if (this.suggestion && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === 'Tab') return
      this.update()
    },
    choose(option) {
      const el = this.element()
      const found = this.suggestion
      if (!el || !found || !option) return
      const result = applyCaptureSuggestion(el.value, found, option.tag)
      this.suggestion = null
      this.$emit('update:modelValue', result.text)
      this.$nextTick(() => {
        el.focus()
        el.setSelectionRange(result.caret, result.caret)
      })
    },
    onBlur() {
      this.suggestion = null
    },
  },
}
</script>
